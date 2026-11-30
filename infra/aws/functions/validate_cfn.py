"""Validation script for infra/aws/stack.yml and CloudFront routing setup."""

import re
import sys
from pathlib import Path

STACK_PATH = Path("infra/aws/stack.yml")
FUNCTION_PATH = Path("infra/aws/functions/spa-rewrite.js")


def validate_function():
    print("Checking CloudFront function source...")
    if not FUNCTION_PATH.exists():
        print(f"FAIL: {FUNCTION_PATH} missing")
        return False
    content = FUNCTION_PATH.read_text(encoding="utf-8")
    assert "function handler(event)" in content, "handler missing"
    assert "/index.html" in content, "index.html missing"
    assert "/api" in content, "api guard missing"
    print("  ✓ spa-rewrite.js exists and has required guards")
    return True


def validate_stack_yaml():
    print("Checking infra/aws/stack.yml...")
    if not STACK_PATH.exists():
        print(f"FAIL: {STACK_PATH} missing")
        return False
    text = STACK_PATH.read_text(encoding="utf-8")

    # 1. CustomErrorResponses must NOT exist in stack.yml
    if "CustomErrorResponses:" in text:
        print("FAIL: CustomErrorResponses found in stack.yml! It should be removed.")
        return False
    print("  ✓ No global CustomErrorResponses in stack.yml")

    # 2. SpaRewriteFunction definition
    if "SpaRewriteFunction:" not in text:
        print("FAIL: SpaRewriteFunction resource definition missing!")
        return False
    if "Type: AWS::CloudFront::Function" not in text:
        print("FAIL: AWS::CloudFront::Function resource type missing!")
        return False
    print("  ✓ SpaRewriteFunction resource is defined")

    # 3. Function association in DefaultCacheBehavior
    default_cache_match = re.search(
        r"DefaultCacheBehavior:.*?(CacheBehaviors:|\Z)", text, re.DOTALL
    )
    if not default_cache_match:
        print("FAIL: DefaultCacheBehavior not found")
        return False
    default_cache_block = default_cache_match.group(0)

    if "FunctionAssociations:" not in default_cache_block:
        print("FAIL: FunctionAssociations missing from DefaultCacheBehavior!")
        return False
    if "SpaRewriteFunction.FunctionARN" not in default_cache_block:
        print("FAIL: SpaRewriteFunction.FunctionARN not referenced in DefaultCacheBehavior!")
        return False
    print("  ✓ FunctionAssociations correctly attached to DefaultCacheBehavior")

    # 4. API CacheBehavior must NOT have FunctionAssociations or CustomErrorResponses
    api_cache_match = re.search(
        r"- PathPattern: /api/\*.*?(WebPolicy:|\Z)", text, re.DOTALL
    )
    if not api_cache_match:
        print("FAIL: /api/* CacheBehavior not found")
        return False
    api_cache_block = api_cache_match.group(0)

    if "FunctionAssociations:" in api_cache_block:
        print("FAIL: FunctionAssociations found in /api/* CacheBehavior!")
        return False
    print("  ✓ /api/* CacheBehavior is clean and isolated from frontend rewrites")

    return True


if __name__ == "__main__":
    ok = validate_function() and validate_stack_yaml()
    if ok:
        print("\nAll CloudFormation & routing validations PASSED!")
        sys.exit(0)
    else:
        print("\nValidations FAILED!")
        sys.exit(1)
