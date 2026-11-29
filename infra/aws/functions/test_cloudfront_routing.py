"""CloudFront routing simulator and configuration assertions.

Verifies:
1. /api routes to EC2 (Origin: API).
2. /api/health routes to EC2 (Origin: API).
3. /api/jobs/123 routes to EC2 (Origin: API).
4. /dashboard routes to S3 (Origin: website) and is rewritten to /index.html.
5. Neither API behavior has the SPA rewrite function attached.
6. Frontend behavior has the SPA rewrite function attached.
"""

import fnmatch
import re
import sys
from pathlib import Path
import yaml

STACK_PATH = Path("infra/aws/stack.yml")
FUNCTION_PATH = Path("infra/aws/functions/spa-rewrite.js")


def load_stack():
    # Setup custom constructors for CloudFormation intrinsics
    for tag in ["!Sub", "!GetAtt", "!Ref"]:
        yaml.SafeLoader.add_constructor(
            tag,
            lambda loader, node: (
                node.value
                if isinstance(node, yaml.ScalarNode)
                else (
                    [loader.construct_object(i) for i in node.value]
                    if isinstance(node, yaml.SequenceNode)
                    else {
                        loader.construct_object(k): loader.construct_object(v)
                        for k, v in node.value
                    }
                )
            ),
        )

    with open(STACK_PATH, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def simulate_cf_handler(uri, querystring=None):
    """Simulate the JavaScript handler in spa-rewrite.js."""
    if uri == "/index.html":
        return uri
    if uri == "/api" or uri.startswith("/api/"):
        return uri
    if re.search(r"\.[a-z0-9]{2,5}$", uri, re.IGNORECASE):
        return uri
    return "/index.html"


def match_cache_behavior(path, cache_behaviors, default_behavior):
    """Simulate CloudFront's cache behavior path matching.

    CloudFront evaluates CacheBehaviors in definition order. If a pattern
    matches, that behavior is used. Otherwise DefaultCacheBehavior is used.
    """
    for behavior in cache_behaviors:
        pattern = behavior["PathPattern"]
        # In CloudFront, * matches zero or more chars, ? matches one char
        if fnmatch.fnmatch(path, pattern):
            return behavior, pattern
    return default_behavior, "Default (*)"


def test_routing():
    doc = load_stack()
    dist_config = doc["Resources"]["Edge"]["Properties"]["DistributionConfig"]
    origins = {orig["Id"]: orig for orig in dist_config["Origins"]}
    cache_behaviors = dist_config.get("CacheBehaviors", [])
    default_behavior = dist_config["DefaultCacheBehavior"]

    print("=== CloudFront Distribution Configuration Assertions ===")
    print(f"Origins found: {list(origins.keys())}")
    assert "API" in origins, "API origin (EC2) missing!"
    assert "website" in origins, "Website origin (S3) missing!"
    print("  ✓ Origins 'API' and 'website' declared")

    # Assert origins map to expected targets
    assert (
        "Host" in str(origins["API"]["DomainName"])
    ), "API origin must point to EC2 Host"
    assert (
        "WebBucket" in str(origins["website"]["DomainName"])
    ), "Website origin must point to WebBucket (S3)"
    print("  ✓ Origin targets mapped correctly (API -> EC2, website -> S3)")

    # Assert DefaultCacheBehavior
    assert (
        default_behavior["TargetOriginId"] == "website"
    ), "DefaultCacheBehavior must target website"
    assert (
        "FunctionAssociations" in default_behavior
    ), "DefaultCacheBehavior must have FunctionAssociations"
    assert (
        "SpaRewriteFunction"
        in str(default_behavior["FunctionAssociations"][0]["FunctionARN"])
    ), "DefaultCacheBehavior must associate SpaRewriteFunction"
    print("  ✓ DefaultCacheBehavior targets S3 and attaches SpaRewriteFunction")

    # Assert CacheBehaviors for API
    api_patterns = [b["PathPattern"] for b in cache_behaviors]
    print(f"Cache behavior patterns: {api_patterns}")
    assert (
        "/api" in api_patterns
    ), "Exact '/api' cache behavior pattern missing from CacheBehaviors!"
    assert (
        "/api/*" in api_patterns
    ), "'/api/*' cache behavior pattern missing from CacheBehaviors!"
    print("  ✓ Both '/api' and '/api/*' cache behaviors are explicitly declared")

    for behavior in cache_behaviors:
        pattern = behavior["PathPattern"]
        assert (
            behavior["TargetOriginId"] == "API"
        ), f"Behavior {pattern} must target API origin"
        assert (
            "FunctionAssociations" not in behavior
        ), f"API behavior {pattern} must NOT have FunctionAssociations!"
        print(f"  ✓ Behavior '{pattern}' targets EC2 API with NO function attached")

    print("\n=== Path Resolution & Routing Assertions ===")

    test_cases = [
        # (path, expected_origin_id, expected_effective_uri, description)
        ("/api", "API", "/api", "Exact /api routes to EC2 API"),
        ("/api/health", "API", "/api/health", "/api/health routes to EC2 API"),
        (
            "/api/jobs/123",
            "API",
            "/api/jobs/123",
            "/api/jobs/123 routes to EC2 API",
        ),
        (
            "/api/optimize",
            "API",
            "/api/optimize",
            "/api/optimize routes to EC2 API",
        ),
        (
            "/dashboard",
            "website",
            "/index.html",
            "/dashboard routes to S3 and rewrites to /index.html",
        ),
        (
            "/plans/42",
            "website",
            "/index.html",
            "/plans/42 routes to S3 and rewrites to /index.html",
        ),
        (
            "/scenario/new",
            "website",
            "/index.html",
            "/scenario/new routes to S3 and rewrites to /index.html",
        ),
        (
            "/assets/main.js",
            "website",
            "/assets/main.js",
            "Static asset .js routes to S3 and is preserved",
        ),
        (
            "/assets/style.css",
            "website",
            "/assets/style.css",
            "Static asset .css routes to S3 and is preserved",
        ),
        (
            "/index.html",
            "website",
            "/index.html",
            "/index.html routes to S3 and is preserved",
        ),
    ]

    for path, expected_origin, expected_uri, desc in test_cases:
        behavior, matched_pattern = match_cache_behavior(
            path, cache_behaviors, default_behavior
        )
        origin_id = behavior["TargetOriginId"]
        assert (
            origin_id == expected_origin
        ), f"FAILED: {path} mapped to {origin_id}, expected {expected_origin}"

        # If it reaches website origin, it undergoes viewer-request rewrite via SpaRewriteFunction
        if origin_id == "website":
            final_uri = simulate_cf_handler(path)
        else:
            final_uri = path  # API behaviors have no function attached

        assert (
            final_uri == expected_uri
        ), f"FAILED: {path} final URI was {final_uri}, expected {expected_uri}"
        print(
            f"  ✓ [{matched_pattern:12}] {path:18} -> Origin: {origin_id:7} -> URI: {final_uri:12} ({desc})"
        )

    print("\nAll CloudFront routing and behavior assertions PASSED successfully!")


if __name__ == "__main__":
    test_routing()
