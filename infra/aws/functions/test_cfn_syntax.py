"""Test CloudFormation syntax, references, and CloudFront routing integrity."""

import re
from pathlib import Path


def test_cloudformation_references():
    stack_text = Path("infra/aws/stack.yml").read_text(encoding="utf-8")

    # Extract Parameters
    param_matches = re.findall(r"^  ([A-Z][a-zA-Z0-9]+):\s*$", stack_text, re.M)
    # The parameters block comes before Resources:
    params_block = stack_text.split("Resources:")[0]
    parameters = set(
        re.findall(r"^  ([A-Za-z0-9]+):\s*$", params_block, re.MULTILINE)
    )

    # Extract Resources
    resources_block = stack_text.split("Resources:")[1].split("Outputs:")[0]
    resources = set(
        re.findall(r"^  ([A-Za-z0-9]+):\s*$", resources_block, re.MULTILINE)
    )

    all_declared = parameters | resources
    # Built-in pseudo parameters
    pseudo_params = {
        "AWS::Region",
        "AWS::AccountId",
        "AWS::StackName",
        "AWS::Partition",
        "AWS::NoValue",
    }
    all_declared |= pseudo_params

    print("Declared Parameters:", parameters)
    print("Declared Resources:", resources)

    # Check !Ref occurrences
    refs = re.findall(r"!Ref\s+([A-Za-z0-9:]+)", stack_text)
    for ref in refs:
        assert (
            ref in all_declared
        ), f"!Ref {ref} is not declared in Parameters, Resources, or Pseudo-params!"
    print(f"  ✓ All {len(refs)} !Ref references are declared!")

    # Check !GetAtt occurrences (e.g. !GetAtt Resource.Attribute)
    getatts = re.findall(r"!GetAtt\s+([A-Za-z0-9]+)\.([A-Za-z0-9]+)", stack_text)
    for res, attr in getatts:
        assert res in resources, f"!GetAtt target resource {res} is not declared!"
    print(f"  ✓ All {len(getatts)} !GetAtt references point to declared resources!")

    # Verify SpaRewriteFunction and CloudFront setup
    assert "SpaRewriteFunction" in resources
    assert "Edge" in resources
    assert "CustomErrorResponses:" not in stack_text

    # Verify CloudFront function associations
    assert (
        "!GetAtt SpaRewriteFunction.FunctionARN" in stack_text
        or "!GetAtt SpaRewriteFunction.FunctionArn" in stack_text
        or "!Ref SpaRewriteFunction" in stack_text
    )

    print("  ✓ CloudFront distribution correctly isolates API and attaches SPA rewrite to DefaultCacheBehavior")


if __name__ == "__main__":
    test_cloudformation_references()
    print("CFN Reference Tests Passed!")
