#!/usr/bin/env python3
"""Tests for tools/wiz_redact.py. Owner: integrator.

Run: python3 -I tools/wiz_redact_tests.py

The `wiz` skill pipes every post through tools/wiz_redact.py (#259), so a rule that stops matching
leaks an account id, an authorization code or a secret into a public comment and says nothing. Each
case starts the real script as a subprocess under `python3 -I`, in D-3's shape, feeds it text on
stdin and compares stdout, stderr and the exit code with values written out by hand. Each of the
ten rules has at least one case that turns red when that rule is removed from the script; #259's
merge body names the mutation and the case. #468 added the terminal's --stream mode and P-04's
passing case lines, which a post carries as they are. #1004 added the user pool id and the SSM
session id, and the hash guard that keeps a twelve-digit run inside a hexadecimal word, each case
run in both modes.

The ids, codes and secrets below are made up for the cases; none is a real account or credential.
"""
from __future__ import annotations

import pathlib
import select
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "tools" / "wiz_redact.py"

ACCESS_DENIED_EXIT = 3


def redact(text: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), *args],
        input=text.encode("utf-8"),
        capture_output=True,
        timeout=60,
        check=False,
    )


class Redacts(unittest.TestCase):
    def assertRedacts(self, text: str, expected: str, *args: str) -> None:
        done = redact(text, *args)
        self.assertEqual(done.returncode, 0, done.stderr.decode())
        self.assertEqual(done.stderr.decode(), "")
        self.assertEqual(done.stdout.decode("utf-8"), expected)


class NothingToRedact(Redacts):
    def test_text_with_nothing_to_redact_passes_through_unchanged(self) -> None:
        text = (
            "## A4, read-back\n"
            "\n"
            "exit=0\n"
            '{"desired": 1, "running": 1, "pending": 0, "cpu": "256", "memory": "1024"}\n'
            "the redirect carried `?code=` -- response_type=code&scope=openid\n"
            "a build number 12345678901 (eleven digits) and 1234567890123 (thirteen)\n"
            "Values=spa-platform, ClientIds counted: 2, café\n"
        )
        self.assertRedacts(text, text)

    def test_empty_input_gives_empty_output(self) -> None:
        self.assertRedacts("", "")

    def test_bytes_that_are_not_utf8_pass_through_unchanged(self) -> None:
        raw = b"line one\n\xff\xfe not utf-8\n"
        done = subprocess.run([sys.executable, "-I", str(SCRIPT)], input=raw,
                              capture_output=True, timeout=60, check=False)
        self.assertEqual(done.returncode, 0, done.stderr.decode())
        self.assertEqual(done.stdout, raw)


class RuleOneAccountIds(Redacts):
    def test_a_twelve_digit_number_becomes_account(self) -> None:
        self.assertRedacts("account 123456789012 is the pin\n", "account <account> is the pin\n")

    def test_a_dashed_twelve_digit_number_becomes_account(self) -> None:
        self.assertRedacts("Account ID: 1234-5678-9012\n", "Account ID: <account>\n")

    def test_every_twelve_digit_number_goes_without_the_option(self) -> None:
        self.assertRedacts('{"Account": "210987654321", "pin": 123456789012}\n',
                           '{"Account": "<account>", "pin": <account>}\n')

    def test_a_twelve_digit_number_between_hyphens_becomes_account(self) -> None:
        # A CDK bootstrap bucket carries the account between hyphens; a card-like 16-digit dashed
        # number is not an account.
        self.assertRedacts("cdk-hnb659fds-assets-123456789012-us-east-1 x-210987654321\n"
                           "1234-5678-9012-3456\n",
                           "cdk-hnb659fds-assets-<account>-us-east-1 x-<account>\n"
                           "1234-5678-9012-3456\n")

    def test_keep_last_four_keeps_the_last_four_digits(self) -> None:
        self.assertRedacts("account 123456789012 and 1234-5678-4321\n",
                           "account <account-9012> and <account-4321>\n",
                           "--keep-last-four")

    def test_keep_last_four_still_reduces_an_arn_to_its_resource(self) -> None:
        self.assertRedacts("arn:aws:iam::123456789012:role/spa-platform-poc-task\n",
                           "role/spa-platform-poc-task\n", "--keep-last-four")


class RuleTwoArns(Redacts):
    def test_a_twelve_digit_id_inside_an_arn_leaves_only_the_resource(self) -> None:
        self.assertRedacts(
            "role: arn:aws:iam::123456789012:role/spa-platform-poc-task\n",
            "role: role/spa-platform-poc-task\n",
        )

    def test_an_arn_with_a_region_inside_json(self) -> None:
        self.assertRedacts(
            '["arn:aws:ecs:us-east-1:123456789012:service/spa-poc/gateway", '
            '"arn:aws:logs:us-east-1:123456789012:log-group:/spa-platform/poc/gateway:*"]\n',
            '["service/spa-poc/gateway", "log-group:/spa-platform/poc/gateway:*"]\n',
        )

    def test_an_arn_without_an_account(self) -> None:
        self.assertRedacts("bucket arn:aws:s3:::spa-poc-releases/app1\n",
                           "bucket spa-poc-releases/app1\n")


class RuleThreeValuesAfterAKey(Redacts):
    def test_a_code_in_a_url_is_elided(self) -> None:
        self.assertRedacts(
            "https://app1.spa-poc.test:8443/signin-oidc?code=4f1c2e9a-77aa-4c1b&state=abc\n",
            "https://app1.spa-poc.test:8443/signin-oidc?code=<elided>&state=<elided>\n",
        )

    def test_a_state_and_the_oauth_secrets_in_a_url_are_elided(self) -> None:
        self.assertRedacts(
            "cb?state=Zm9vYmFy&code_verifier=dBjftJeZ4CVP&client_secret=s3cr3t&access_token=at1&scope=openid\n",
            "cb?state=<elided>&code_verifier=<elided>&client_secret=<elided>&access_token=<elided>&scope=openid\n",
        )

    def test_a_client_id_in_a_url_is_elided(self) -> None:
        self.assertRedacts(
            "authorize?response_type=code&client_id=3n4b5c6d7e8f9g0h&scope=openid\n",
            "authorize?response_type=code&client_id=<elided>&scope=openid\n",
        )

    def test_aws_clientid_clientsecret_and_sessiontoken_are_elided(self) -> None:
        self.assertRedacts(
            '{"UserPoolClient": {"ClientId": "3n4b5c6d7e8f9g0h", "ClientSecret": "s3cr3t-v4lu3"},\n'
            ' "Credentials": {"SessionToken": "IQoJb3JpZ2luX2VjE"}}\n',
            '{"UserPoolClient": {"ClientId": "<elided>", "ClientSecret": "<elided>"},\n'
            ' "Credentials": {"SessionToken": "<elided>"}}\n',
        )

    def test_a_key_in_cli_shorthand_is_elided(self) -> None:
        self.assertRedacts("--client ClientId=3n4b5c6d7e8f9g0h\n", "--client ClientId=<elided>\n")

    def test_a_parameters_value_is_elided(self) -> None:
        self.assertRedacts(
            '{"Parameter": {"Name": "/spa-platform/poc/app1/client-secret", "Type": "SecureString",'
            ' "Value": "s3cr3t-v4lu3", "Version": 1}}\n',
            '{"Parameter": {"Name": "/spa-platform/poc/app1/client-secret", "Type": "SecureString",'
            ' "Value": "<elided>", "Version": 1}}\n',
        )

    def test_a_tags_value_is_kept(self) -> None:
        text = ('{"Tags": [{"Key": "Platform", "Value": "spa-platform"}]}\n'
                "--tags Key=Platform,Value=spa-platform\n")
        self.assertRedacts(text, text)

    def test_a_key_in_a_nested_object_does_not_keep_the_parameters_value(self) -> None:
        self.assertRedacts('{"Parameter": {"Value": "s3cr3t", "Tags": [{"Key": "k"}]}}\n',
                           '{"Parameter": {"Value": "<elided>", "Tags": [{"Key": "k"}]}}\n')


class RuleFourJsonMembers(Redacts):
    def test_a_client_id_in_json_is_elided(self) -> None:
        self.assertRedacts(
            '{"app1": {"clientId": "3n4b5c6d7e8f9g0h", "host": "app1.spa-poc.test"}}\n',
            '{"app1": {"clientId": "<elided>", "host": "app1.spa-poc.test"}}\n',
        )

    def test_each_named_member_is_elided_whatever_its_value(self) -> None:
        self.assertRedacts(
            '{"secret": "abc\\"def", "SecretString": "{\\"clientSecret\\":\\"x\\"}",\n'
            ' "AccessKeyId": "ASIAEXAMPLEEXAMPLE", "SecretAccessKey": {"nested": [1, "}"]},'
            ' "kept": true}\n',
            '{"secret": "<elided>", "SecretString": "<elided>",\n'
            ' "AccessKeyId": "<elided>", "SecretAccessKey": "<elided>",'
            ' "kept": true}\n',
        )

    def test_the_oauth_token_members_are_elided(self) -> None:
        self.assertRedacts(
            '{"access_token": "eyJhbGciOi.payload.sig", "refresh_token": "r3fr3sh", "id_token": "eyJ0eXAi",'
            ' "client_secret": "s3cr3t", "token_type": "Bearer", "expires_in": 3600}\n',
            '{"access_token": "<elided>", "refresh_token": "<elided>", "id_token": "<elided>",'
            ' "client_secret": "<elided>", "token_type": "Bearer", "expires_in": 3600}\n',
        )


    def test_a_state_and_a_code_held_as_json_members_are_elided(self) -> None:
        self.assertRedacts('{"code": "4f1c2e9a", "state": "Zm9vYmFy", "error_code": "E1"}\n',
                           '{"code": "<elided>", "state": "<elided>", "error_code": "E1"}\n')

    def test_headers_held_as_json_members_are_elided_in_any_case(self) -> None:
        self.assertRedacts(
            '{"set-cookie": ["sid=abc123; path=/", "theme=dark"], "Authorization": "Bearer abc",'
            ' "x-xsrf-token": "t0k", "X-Amz-Security-Token": "IQoJb3", "content-type": "text/html"}\n',
            '{"set-cookie": "<elided>", "Authorization": "<elided>",'
            ' "x-xsrf-token": "<elided>", "X-Amz-Security-Token": "<elided>", "content-type": "text/html"}\n',
        )


class RuleFiveCookies(Redacts):
    def test_a_set_cookie_value_is_elided_and_its_attributes_are_kept(self) -> None:
        self.assertRedacts(
            "< Set-Cookie: __Host-spa.session=CfDJ8N0sess; path=/; secure; samesite=lax; httponly\n",
            "< Set-Cookie: __Host-spa.session=<elided>; path=/; secure; samesite=lax; httponly\n",
        )

    def test_every_cookie_of_a_cookie_line_is_elided(self) -> None:
        self.assertRedacts(
            "> Cookie: __Host-spa.session=CfDJ8N0sess; theme=dark; .AspNetCore.Antiforgery.x=tok\n",
            "> Cookie: __Host-spa.session=<elided>; theme=<elided>; .AspNetCore.Antiforgery.x=<elided>\n",
        )

    def test_an_expires_attribute_keeps_its_date(self) -> None:
        self.assertRedacts(
            "Set-Cookie: sid=abc123; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Max-Age=60\n",
            "Set-Cookie: sid=<elided>; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Max-Age=60\n",
        )


class RuleSixAuthorization(Redacts):
    def test_a_bearer_credential_is_elided_and_its_scheme_is_kept(self) -> None:
        self.assertRedacts("> Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig\n",
                           "> Authorization: Bearer <elided>\n")

    def test_a_basic_credential_is_elided(self) -> None:
        self.assertRedacts("Authorization: Basic dXNlcjpwYXNz\n", "Authorization: Basic <elided>\n")

    def test_a_bare_bearer_token_is_elided_and_the_words_are_not(self) -> None:
        self.assertRedacts("sent Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig as the Bearer token\n",
                           "sent Bearer <elided> as the Bearer token\n")


class RuleSevenTokenHeaders(Redacts):
    def test_an_antiforgery_header_and_an_aws_session_token_header_are_elided(self) -> None:
        self.assertRedacts("> X-XSRF-TOKEN: CfDJ8tok\n> x-amz-security-token: IQoJb3JpZ2lu\n",
                           "> X-XSRF-TOKEN: <elided>\n> x-amz-security-token: <elided>\n")

    def test_a_presigned_urls_token_and_signature_are_elided(self) -> None:
        self.assertRedacts(
            "https://b.s3.amazonaws.com/k?X-Amz-Security-Token=IQoJb3&X-Amz-Expires=60&X-Amz-Signature=abc123\n",
            "https://b.s3.amazonaws.com/k?X-Amz-Security-Token=<elided>&X-Amz-Expires=60&X-Amz-Signature=<elided>\n",
        )


class RuleEightTerraformClientIds(Redacts):
    def test_a_user_pool_clients_terraform_id_is_elided_and_other_ids_are_kept(self) -> None:
        self.assertRedacts(
            'aws_cognito_user_pool_client.app["app3"]: Creation complete after 2s [id=3n4b5c6d7e8f9g0h1i2j3k4l5m]\n'
            'aws_cognito_user_pool_client.app["app3"]: Refreshing state... [id=3n4b5c6d7e8f9g0h1i2j3k4l5m]\n'
            'aws_ssm_parameter.client_secret["app3"]: Creation complete after 1s [id=/spa-platform/poc/app3/client-secret]\n',
            'aws_cognito_user_pool_client.app["app3"]: Creation complete after 2s [id=<elided>]\n'
            'aws_cognito_user_pool_client.app["app3"]: Refreshing state... [id=<elided>]\n'
            'aws_ssm_parameter.client_secret["app3"]: Creation complete after 1s [id=/spa-platform/poc/app3/client-secret]\n',
        )

    def test_the_stream_elides_a_user_pool_clients_terraform_id(self) -> None:
        self.assertRedacts('aws_cognito_user_pool_client.app["app3"]: Destroying... [id=3n4b5c6d7e8f9g0h1i2j3k4l5m]\n',
                           'aws_cognito_user_pool_client.app["app3"]: Destroying... [id=<elided>]\n',
                           "--stream")

    def test_a_client_id_in_a_plans_client_id_id_or_value_attribute_is_elided_at_25_or_26_characters(self) -> None:
        # The cell's two client ids are 25 and 26 characters; the sitting log of 2026-10-27 prints each
        # as the client's `id`, the branding's `client_id` and the task definition's env `value`.
        self.assertRedacts(
            '      - id                                            = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> null\n'
            '      - client_id                   = "3n4b5c6d7e8f9g0h1i2j3k4l5m" -> null\n'
            '      - client_id                   = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> null\n'
            '                          - name  = "MockApi__App1Client"\n'
            '                          - value = "3n4b5c6d7e8f9g0h1i2j3k4l5"\n',
            '      - id                                            = "<elided>" -> null\n'
            '      - client_id                   = "<elided>" -> null\n'
            '      - client_id                   = "<elided>" -> null\n'
            '                          - name  = "MockApi__App1Client"\n'
            '                          - value = "<elided>"\n',
        )

    def test_other_attributes_of_the_same_plans_are_kept(self) -> None:
        text = (
            '      - managed_login_branding_id   = "d44f0937-7779-4298-825d-55f4091f8a57" -> null\n'
            '      - region                      = "us-east-2" -> null\n'
            '      - id                          = "spa-platform-poc" -> null\n'
            '      - id     = "spa-platform-poc-task:spa-platform-poc-task" -> null\n'
        )
        self.assertRedacts(text, text)

    def test_a_value_one_step_outside_the_client_id_shape_is_kept(self) -> None:
        # Each line misses the client-id shape by one step, so each turns red under one widening of
        # the matcher: the length bound (24 and 27 characters), the character class (upper case, a
        # hyphen), the key list (`name`, `client_name`) and the lookbehind (`_id` and `-id` endings).
        text = (
            '      - id                          = "3n4b5c6d7e8f9g0h1i2j3k4l" -> null\n'
            '      - id                          = "3n4b5c6d7e8f9g0h1i2j3k4l5m6" -> null\n'
            '      - client_id                   = "3N4B5C6D7E8F9G0H1I2J3K4L5" -> null\n'
            '      - client_id                   = "3n4b5c6d7e8f9g0h1i2j3k4-5" -> null\n'
            '      - name                        = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> null\n'
            '      - client_name                 = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> null\n'
            '      - managed_login_branding_id   = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> null\n'
            '          - "app-id"                = "3n4b5c6d7e8f9g0h1i2j3k4l5"\n'
        )
        self.assertRedacts(text, text)

    def test_a_plans_client_id_attribute_and_the_outputs_clientid_are_elided(self) -> None:
        # The shapes a destroy plan and an apply's Outputs block printed in the sitting of 2026-10-27;
        # its clientId lines are elided by HCL_CLIENT_ID whatever their length, and its id line by
        # HCL_CLIENT_IDS, which accepts the 25- or 26-character shapes exercised above.
        self.assertRedacts(
            '  - resource "aws_cognito_user_pool_client" "app" {\n'
            '      - id                                            = "3n4b5c6d7e8f9g0h1i2j3k4l5m" -> null\n'
            '      - name                                          = "app3" -> null\n'
            '  - resource "aws_ssm_parameter" "client_secret" {\n'
            '      - id          = "/spa-platform/poc/app3/client-secret" -> null\n'
            '      + id                     = (known after apply)\n'
            'clients = {\n'
            '  "app3" = {\n'
            '    "clientId" = "3n4b5c6d7e8f9g0h1i2j3k4l5m"\n'
            '    "secretParameter" = "/spa-platform/poc/app3/client-secret"\n'
            '  }\n'
            '}\n'
            '    clientId = "3n4b5c6d7e8f9g0h1i2j3k4l5m"\n',
            '  - resource "aws_cognito_user_pool_client" "app" {\n'
            '      - id                                            = "<elided>" -> null\n'
            '      - name                                          = "app3" -> null\n'
            '  - resource "aws_ssm_parameter" "client_secret" {\n'
            '      - id          = "/spa-platform/poc/app3/client-secret" -> null\n'
            '      + id                     = (known after apply)\n'
            'clients = {\n'
            '  "app3" = {\n'
            '    "clientId" = "<elided>"\n'
            '    "secretParameter" = "/spa-platform/poc/app3/client-secret"\n'
            '  }\n'
            '}\n'
            '    clientId = "<elided>"\n',
        )


class InBothModes(Redacts):
    def assertRedactsInBothModes(self, text: str, expected: str) -> None:
        with self.subTest(mode="post"):
            self.assertRedacts(text, expected)
        with self.subTest(mode="stream"):
            self.assertRedacts(text, expected, "--stream")


class RuleOneLeavesHashesWhole(InBothModes):
    # Sitting D of 2026-11-04 (#1004): the account rule masked part of an image digest and part of a
    # junit file's SHA-256. A twelve-digit run touching a hexadecimal letter is part of a hash word.
    def test_a_sha256_digest_holding_a_twelve_digit_run_is_kept(self) -> None:
        # The run ends the digest, so only the letter before it marks it as part of the word.
        text = ("imageDigest sha256:9e8d7c6b5a4f3e2d1c0b9e8d7c6b5a4f3e2d1c0b9e8d7c6b5a4f123456789012\n"
                "gateway@sha256:4E5F210987654321A0BC1D2E3F4A5B6C7D8E9F0C1D2E3F4A5B6C7D8E9F0C1D2E\n")
        self.assertRedactsInBothModes(text, text)

    def test_a_bare_sha256_holding_a_twelve_digit_run_is_kept(self) -> None:
        # The run starts the hash, so only the letter after it marks it as part of the word.
        text = "123456789012fe9e8d7c6b5a4f3e2d1c0b9e8d7c6b5a4f3e2d1c0b9e8d7c6b5a  TestResults/junit.xml\n"
        self.assertRedactsInBothModes(text, text)

    def test_an_ecs_task_id_holding_a_twelve_digit_run_is_kept(self) -> None:
        # A sitting browser's observation line names the task that answered (#1033, #1065). A task
        # id is 32 hexadecimal digits, shorter than a SHA-256, and an account beside it still goes.
        self.assertRedactsInBothModes(
            "instance=4f1c123456789012a9d8e4abcdefabcd x 123456789012 y\n",
            "instance=4f1c123456789012a9d8e4abcdefabcd x <account> y\n",
        )

    def test_a_bare_twelve_digit_account_id_is_still_masked(self) -> None:
        self.assertRedactsInBothModes(
            "account 123456789012, 210987654321.dkr.ecr.us-east-2.amazonaws.com, -123456789012-\n",
            "account <account>, <account>.dkr.ecr.us-east-2.amazonaws.com, -<account>-\n",
        )

    def test_a_run_beside_a_word_that_is_not_hexadecimal_is_still_masked(self) -> None:
        # A hexadecimal letter beside the run is not enough: the whole word must be hexadecimal and
        # longer than the run, so a name ending in "web" or "lab" does not carry an account out.
        self.assertRedactsInBothModes(
            "web123456789012 lab123456789012x 123456789012fez\n",
            "web<account> lab<account>x <account>fez\n",
        )


class RuleNineUserPoolIds(InBothModes):
    def test_a_user_pool_id_is_masked(self) -> None:
        # The identity root's apply output, a plan's issuer value and a pool's ARN.
        self.assertRedactsInBothModes(
            'user_pool_id = "us-east-2_Ab3dE6gH9"\n'
            '                          - value = "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_7PJ6SDHlO"\n'
            "arn:aws:cognito-idp:us-east-2:123456789012:userpool/us-east-2_Ab3dE6gH9\n"
            "--user-pool-id us-gov-west-1_9ZYXWVUTS spa-poc-us-east-2_Ab3dE6gH9\n",
            'user_pool_id = "<user-pool>"\n'
            '                          - value = "https://cognito-idp.us-east-2.amazonaws.com/<user-pool>"\n'
            "userpool/<user-pool>\n"
            "--user-pool-id <user-pool> spa-poc-<user-pool>\n",
        )

    def test_a_region_beside_nine_lowercase_letters_is_kept(self) -> None:
        # A pool id's nine characters carry a digit or a capital; a word does not.
        text = "us-east-2_telemetry us-east-2_Ab3dE6gH9x us-east-2_Ab3dE6gH\n"
        self.assertRedactsInBothModes(text, text)


class RuleTenSsmSessionIds(InBothModes):
    def test_the_tunnels_session_id_lines_are_masked(self) -> None:
        # tunnel.sh's port forward through the session manager plugin, as sitting D printed it.
        self.assertRedactsInBothModes(
            "Starting session with SessionId: 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d-q2w3e4r5t6y7u8i9o0p1a2s3d4\n"
            "Port 8443 opened for sessionId 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d-q2w3e4r5t6y7u8i9o0p1a2s3d4.\n"
            "Waiting for connections...\n"
            "Exiting session with sessionId: 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d-q2w3e4r5t6y7u8i9o0p1a2s3d4.\n",
            "Starting session with SessionId: <elided>\n"
            "Port 8443 opened for sessionId <elided>.\n"
            "Waiting for connections...\n"
            "Exiting session with sessionId: <elided>.\n",
        )

    def test_a_session_id_held_as_a_json_member_is_masked_and_the_word_sessionids_is_kept(self) -> None:
        self.assertRedactsInBothModes(
            '{"SessionId": "adam-0a1b2c3d4e5f67890", "Status": "Connected"} SessionIds: 2\n',
            '{"SessionId": "<elided>", "Status": "Connected"} SessionIds: 2\n',
        )

    def test_the_plugins_connection_accepted_line_masks_the_id_and_keeps_its_brackets(self) -> None:
        # The plugin's fourth line, printed when a client connects through the forwarded port, as
        # the G6 continuity sitting of 2026-11-13 printed it (#1196).
        self.assertRedactsInBothModes(
            "Waiting for connections...\n"
            "Connection accepted for session [adam-0a1b2c3d4e5f67890].\n"
            "Connection accepted for session [0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d-q2w3e4r5t6y7u8i9o0p1a2s3d4]\n",
            "Waiting for connections...\n"
            "Connection accepted for session [<elided>].\n"
            "Connection accepted for session [<elided>]\n",
        )

    def test_a_sentence_with_for_session_and_no_bracketed_id_is_kept(self) -> None:
        text = ("Stage 3 waits for session two to end.\n"
                "Wait for session [] to fill, then for session [two words].\n")
        self.assertRedactsInBothModes(text, text)

    def test_a_cookie_whose_name_ends_in_sessionid_keeps_rule_fives_shape(self) -> None:
        # The key must start a word: rule 5 elides the cookie's value and keeps its name and `=`.
        self.assertRedactsInBothModes(
            "Cookie: JSESSIONID=abc123; theme=dark\n",
            "Cookie: JSESSIONID=<elided>; theme=<elided>\n",
        )


class RuleEightClientIdsInAttributes(InBothModes):
    # The platform root's MockApi__FragmentClients holds a comma-separated list of client ids, and a
    # plan prints it as a `value` attribute, on either side of a change (#1950). The expected text
    # carries one `<elided>` for each id, so it also holds the count.
    def test_a_list_of_client_ids_in_an_attribute_is_masked_member_by_member(self) -> None:
        # Red when CLIENT_ID_MEMBER must be the whole value (its comma alternatives dropped). The
        # first line, one id, was masked before #1950 as well.
        self.assertRedactsInBothModes(
            '  - value = "3n4b5c6d7e8f9g0h1i2j3k4l5"\n'
            '  - value = "3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c"\n'
            '    "client_id" = "7q8r9s0t1u2v3w4x5y6z7a8b9c,3n4b5c6d7e8f9g0h1i2j3k4l5,1a2b3c4d5e6f7g8h9i0j1k2l3"\n',
            '  - value = "<elided>"\n'
            '  - value = "<elided>,<elided>"\n'
            '    "client_id" = "<elided>,<elided>,<elided>"\n',
        )

    def test_a_list_with_a_space_after_the_comma_is_masked(self) -> None:
        # Red when CLIENT_ID_MEMBER takes no space before the id.
        self.assertRedactsInBothModes(
            '  - value = "3n4b5c6d7e8f9g0h1i2j3k4l5, 7q8r9s0t1u2v3w4x5y6z7a8b9c"\n',
            '  - value = "<elided>, <elided>"\n',
        )

    def test_both_sides_of_a_plans_change_are_masked(self) -> None:
        # Red when HCL_CLIENT_IDS loses its `->` part, which leaves the right side.
        self.assertRedactsInBothModes(
            '  ~ value = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> "7q8r9s0t1u2v3w4x5y6z7a8b9c"\n'
            '  ~ value = "3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c"'
            ' -> "3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c,1a2b3c4d5e6f7g8h9i0j1k2l3" # forces replacement\n',
            '  ~ value = "<elided>" -> "<elided>"\n'
            '  ~ value = "<elided>,<elided>"'
            ' -> "<elided>,<elided>,<elided>" # forces replacement\n',
        )

    def test_a_change_from_an_empty_or_null_value_is_masked_on_its_right_side(self) -> None:
        # Red when HCL_CLIENT_IDS needs a character inside the left side's quotes, and its last line
        # when the left side cannot be `null`.
        self.assertRedactsInBothModes(
            '  ~ value = "" -> "3n4b5c6d7e8f9g0h1i2j3k4l5"\n'
            '  ~ value = "" -> "3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c"\n'
            '  ~ value = null -> "3n4b5c6d7e8f9g0h1i2j3k4l5"\n',
            '  ~ value = "" -> "<elided>"\n'
            '  ~ value = "" -> "<elided>,<elided>"\n'
            '  ~ value = null -> "<elided>"\n',
        )

    def test_a_member_of_another_shape_is_kept_beside_a_masked_id(self) -> None:
        # Red when a value is masked only if every member is an id. The last member holds an escaped
        # quote, which does not end the value.
        self.assertRedactsInBothModes(
            '  - value = "image-check-app1,3n4b5c6d7e8f9g0h1i2j3k4l5"\n'
            '  - value = "7q8r9s0t1u2v3w4x5y6z7a8b9c, image-check-app1"\n'
            '  - value = "a \\"quoted\\" word,3n4b5c6d7e8f9g0h1i2j3k4l5"\n',
            '  - value = "image-check-app1,<elided>"\n'
            '  - value = "<elided>, image-check-app1"\n'
            '  - value = "a \\"quoted\\" word,<elided>"\n',
        )

    def test_a_list_of_ecs_task_ids_is_kept(self) -> None:
        # Red when CLIENT_ID_MEMBER need not end at a comma or the value's end: a task id is 32
        # characters of the same letters and digits, so its first 26 would go.
        text = ('  - value = "4f1c12ab567890cda9d8e4abcdefabcd,0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b"\n'
                '  ~ value = "" -> "4f1c12ab567890cda9d8e4abcdefabcd, 0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b"\n')
        self.assertRedactsInBothModes(text, text)

    def test_a_bare_word_in_the_client_id_shape_is_kept(self) -> None:
        # Red when CLIENT_ID_MEMBER is applied to the whole text instead of to a named value.
        text = "3n4b5c6d7e8f9g0h1i2j3k4l5\nbuilt 7q8r9s0t1u2v3w4x5y6z7a8b9c, 1a2b3c4d5e6f7g8h9i0j1k2l3\n"
        self.assertRedactsInBothModes(text, text)


class RuleEightClientIdsInJson(InBothModes):
    def test_client_ids_in_a_json_member_are_masked(self) -> None:
        # Red when redact() leaves JSON_CLIENT_IDS out.
        self.assertRedactsInBothModes(
            '{"name": "MockApi__App1Client", "value": "3n4b5c6d7e8f9g0h1i2j3k4l5"}\n'
            '{"name":"MockApi__FragmentClients","value":"3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c"}\n'
            '{"id": "7q8r9s0t1u2v3w4x5y6z7a8b9c", "client_id" : "image-check-app1, 1a2b3c4d5e6f7g8h9i0j1k2l3"}\n',
            '{"name": "MockApi__App1Client", "value": "<elided>"}\n'
            '{"name":"MockApi__FragmentClients","value":"<elided>,<elided>"}\n'
            '{"id": "<elided>", "client_id" : "image-check-app1, <elided>"}\n',
        )

    def test_client_ids_in_a_json_member_inside_an_escaped_string_are_masked(self) -> None:
        # Red when JSON_CLIENT_IDS' quote takes no backslash; the last line, a string inside a string,
        # when it takes one at most.
        self.assertRedactsInBothModes(
            r'"[{\"name\":\"MockApi__App1Client\",\"value\":\"3n4b5c6d7e8f9g0h1i2j3k4l5\"}]"' "\n"
            r'"[{\"value\":\"3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c\"}]"' "\n"
            r'"{\\\"value\\\": \\\"7q8r9s0t1u2v3w4x5y6z7a8b9c, 3n4b5c6d7e8f9g0h1i2j3k4l5\\\"}"' "\n",
            r'"[{\"name\":\"MockApi__App1Client\",\"value\":\"<elided>\"}]"' "\n"
            r'"[{\"value\":\"<elided>,<elided>\"}]"' "\n"
            r'"{\\\"value\\\": \\\"<elided>, <elided>\\\"}"' "\n",
        )

    def test_an_escape_inside_a_json_member_does_not_end_it(self) -> None:
        # Red when JSON_CLIENT_IDS' value may hold no escape, which leaves the id after one; when
        # CLIENT_ID_MEMBER may not end at an escape; and, by its last line, a member inside a member's
        # string, when a value may hold an escaped quote, which hides the inner member.
        self.assertRedactsInBothModes(
            r'{"value": "a\nb, 7q8r9s0t1u2v3w4x5y6z7a8b9c"}' "\n"
            r'{"value": "a\nb,3n4b5c6d7e8f9g0h1i2j3k4l5\n"}' "\n"
            r'"[{\"value\":\"a\\nb,3n4b5c6d7e8f9g0h1i2j3k4l5\\n\"}]"' "\n"
            r'{"value": "{\n\"value\":\"3n4b5c6d7e8f9g0h1i2j3k4l5\"}"}' "\n",
            r'{"value": "a\nb, <elided>"}' "\n"
            r'{"value": "a\nb,<elided>\n"}' "\n"
            r'"[{\"value\":\"a\\nb,<elided>\\n\"}]"' "\n"
            r'{"value": "{\n\"value\":\"<elided>\"}"}' "\n",
        )

    def test_other_json_members_and_other_values_are_kept(self) -> None:
        # Red when JSON_CLIENT_IDS' key list takes `name`, when its opening quote is optional (which
        # reads `app-id` as `id`), and when CLIENT_ID_MEMBER need not end where the member does; its
        # last line, such a member in an attribute's string, when a member may end at an escaped quote.
        text = ('{"name": "3n4b5c6d7e8f9g0h1i2j3k4l5"}\n'
                '{"app-id": "3n4b5c6d7e8f9g0h1i2j3k4l5"}\n'
                '{"value": "4f1c12ab567890cda9d8e4abcdefabcd", "id": "spa-platform-poc"}\n'
                r'  - value = "{\"name\":\"3n4b5c6d7e8f9g0h1i2j3k4l5\"}"' "\n")
        self.assertRedactsInBothModes(text, text)


class RuleEightClientIdsAfterAName(InBothModes):
    def test_client_ids_after_a_mock_api_name_and_a_tab_are_masked(self) -> None:
        # The CLI's text output of a task definition's environment. Red when NAMED_CLIENT_IDS'
        # separator takes no tab.
        self.assertRedactsInBothModes(
            "ENVIRONMENT\tMockApi__App1Client\t3n4b5c6d7e8f9g0h1i2j3k4l5\n"
            "MockApi__App2Client\t7q8r9s0t1u2v3w4x5y6z7a8b9c\n"
            "MockApi__FragmentClients\t3n4b5c6d7e8f9g0h1i2j3k4l5\n"
            "MockApi__FragmentClients\t3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c\n",
            "ENVIRONMENT\tMockApi__App1Client\t<elided>\n"
            "MockApi__App2Client\t<elided>\n"
            "MockApi__FragmentClients\t<elided>\n"
            "MockApi__FragmentClients\t<elided>,<elided>\n",
        )

    def test_client_ids_in_an_environment_assignment_are_masked(self) -> None:
        # Red when NAMED_CLIENT_IDS' separator takes no `=`; its last two lines when the value's
        # opening quote is not taken.
        self.assertRedactsInBothModes(
            "MockApi__FragmentClients=3n4b5c6d7e8f9g0h1i2j3k4l5\n"
            "MockApi__FragmentClients=3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c\n"
            "MockApi__App1Client=image-check-app1, 3n4b5c6d7e8f9g0h1i2j3k4l5, 7q8r9s0t1u2v3w4x5y6z7a8b9c\n"
            "-e MockApi__FragmentClients='3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c' image\n"
            r'"MockApi__FragmentClients=\"3n4b5c6d7e8f9g0h1i2j3k4l5\""' "\n",
            "MockApi__FragmentClients=<elided>\n"
            "MockApi__FragmentClients=<elided>,<elided>\n"
            "MockApi__App1Client=image-check-app1, <elided>, <elided>\n"
            "-e MockApi__FragmentClients='<elided>,<elided>' image\n"
            r'"MockApi__FragmentClients=\"<elided>\""' "\n",
        )

    def test_two_assignments_beside_each_other_are_both_masked(self) -> None:
        # Red when a list's next member may be another of the names, which hides the second value.
        self.assertRedactsInBothModes(
            "MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5, MockApi__App2Client=7q8r9s0t1u2v3w4x5y6z7a8b9c\n"
            "MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5,MockApi__App2Client=7q8r9s0t1u2v3w4x5y6z7a8b9c\n",
            "MockApi__App1Client=<elided>, MockApi__App2Client=<elided>\n"
            "MockApi__App1Client=<elided>,MockApi__App2Client=<elided>\n",
        )

    def test_the_name_as_a_quoted_terraform_key_is_masked_on_both_sides(self) -> None:
        # The environment map as a plan prints it. Red when HCL_CLIENT_IDS' key list leaves the
        # mock API's names out.
        self.assertRedactsInBothModes(
            '  ~ "MockApi__FragmentClients" = "3n4b5c6d7e8f9g0h1i2j3k4l5" -> "3n4b5c6d7e8f9g0h1i2j3k4l5,7q8r9s0t1u2v3w4x5y6z7a8b9c"\n',
            '  ~ "MockApi__FragmentClients" = "<elided>" -> "<elided>,<elided>"\n',
        )

    def test_a_values_end_ends_the_masking(self) -> None:
        # A sentence's full stop, a post's backticks and a space that follows no comma each end a
        # value. Red when a value may end in a full stop, when it may hold a backtick, and when it
        # runs past the space, which leaves the id before the space unmasked.
        self.assertRedactsInBothModes(
            "It held MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5. Then `MockApi__App2Client=7q8r9s0t1u2v3w4x5y6z7a8b9c` too.\n"
            "MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5 7q8r9s0t1u2v3w4x5y6z7a8b9c\n",
            "It held MockApi__App1Client=<elided>. Then `MockApi__App2Client=<elided>` too.\n"
            "MockApi__App1Client=<elided> 7q8r9s0t1u2v3w4x5y6z7a8b9c\n",
        )

    def test_a_quote_a_backslash_or_a_closing_bracket_ends_a_value(self) -> None:
        # Red when UNQUOTED_MEMBER may hold any one of the eight characters that close these lines'
        # values: the id then runs into it and is no whole member, or, past a double quote, the
        # list runs on into the next assignment and hides its value.
        self.assertRedactsInBothModes(
            "MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5;\n"
            "(MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5)\n"
            "[MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5]\n"
            "{MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5}\n"
            "<MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5>\n"
            "\"MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5\",\"MockApi__App2Client=7q8r9s0t1u2v3w4x5y6z7a8b9c\"\n"
            "'MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5'x\n"
            "\\\"MockApi__App1Client=3n4b5c6d7e8f9g0h1i2j3k4l5\\\"\n",
            "MockApi__App1Client=<elided>;\n"
            "(MockApi__App1Client=<elided>)\n"
            "[MockApi__App1Client=<elided>]\n"
            "{MockApi__App1Client=<elided>}\n"
            "<MockApi__App1Client=<elided>>\n"
            "\"MockApi__App1Client=<elided>\",\"MockApi__App2Client=<elided>\"\n"
            "'MockApi__App1Client=<elided>'x\n"
            "\\\"MockApi__App1Client=<elided>\\\"\n",
        )

    def test_another_names_value_and_a_task_id_are_kept(self) -> None:
        # Red when NAMED_CLIENT_IDS takes any MockApi__ name, and when CLIENT_ID_MEMBER need not end
        # where the value does.
        text = ("MockApi__Audience=3n4b5c6d7e8f9g0h1i2j3k4l5\n"
                "MockApi__FragmentClients\t4f1c12ab567890cda9d8e4abcdefabcd\n")
        self.assertRedactsInBothModes(text, text)


class ColourCodes(InBothModes):
    # A console colours its output, and a colour code inside a value stopped every rule (#1950).
    def test_a_colour_code_before_an_observer_line_is_removed(self) -> None:
        # Red when COLOUR_CODE's sub leaves redact(). E0's rollback row and E10 search for the line's
        # start, which the console runner's reset hid.
        self.assertRedactsInBothModes("\x1b[0mF-31: observer polling\n", "F-31: observer polling\n")

    def test_a_colour_code_inside_an_account_id_does_not_hide_it(self) -> None:
        # Red when COLOUR_CODE's sub runs after rule 1 instead of before it.
        self.assertRedactsInBothModes("account 123456\x1b[1m789012\x1b[0m is the pin\n",
                                      "account <account> is the pin\n")

    def test_a_colour_code_inside_a_client_id_does_not_hide_it(self) -> None:
        # Red when COLOUR_CODE takes no semicolon, so the two-number code stays inside the id.
        self.assertRedactsInBothModes(
            '      - id = "3n4b5c6d7e8f\x1b[1;31m9g0h1i2j3k4l5" -> null\n',
            '      - id = "<elided>" -> null\n',
        )

    def test_a_colour_code_inside_a_bearer_token_does_not_hide_it(self) -> None:
        # Red when COLOUR_CODE needs a digit, so the bare reset `ESC[m` stays between the scheme and
        # the token; the second line's code is inside the token.
        self.assertRedactsInBothModes(
            "> Authorization:\x1b[m Bearer\x1b[m eyJhbGciOiJSUzI1NiJ9.e30.sig\n"
            "sent Bearer eyJhbGci\x1b[1mOiJSUzI1NiJ9.e30.sig\n",
            "> Authorization: Bearer <elided>\n"
            "sent Bearer <elided>\n",
        )

    def test_an_escape_sequence_that_is_not_a_colour_code_is_kept(self) -> None:
        # Red when COLOUR_CODE ends in any letter instead of `m`: `ESC[2K` clears a line.
        text = "\x1b[2Kcleared, [0m without its escape\n"
        self.assertRedactsInBothModes(text, text)


class AccessDenied(unittest.TestCase):
    def assertStops(self, text: str) -> None:
        done = redact(text)
        self.assertEqual(done.returncode, ACCESS_DENIED_EXIT)
        self.assertEqual(done.stdout, b"")
        err = done.stderr.decode()
        self.assertEqual(err.count("\n"), 1, err)
        self.assertTrue(err.endswith("\n"))
        self.assertIn("AccessDenied", err)
        self.assertIn("spend limit", err)
        self.assertNotIn("123456789012", err)
        self.assertNotIn("is not authorized", err)

    def test_an_access_denied_exception_stops_without_writing_the_body(self) -> None:
        self.assertStops(
            "An error occurred (AccessDeniedException) when calling the DescribeServices "
            "operation: User: arn:aws:sts::123456789012:assumed-role/x/y is not authorized\n"
        )

    def test_an_s3_access_denied_body_stops_without_writing_the_body(self) -> None:
        self.assertStops(
            '<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>Access Denied'
            "</Message><RequestId>123456789012</RequestId></Error>\nis not authorized\n"
        )

    def test_the_words_access_denied_alone_stop(self) -> None:
        self.assertStops("upload failed: Access Denied (account 123456789012 is not authorized)\n")

    def test_a_refusal_split_by_a_colour_code_stops(self) -> None:
        # Red when main() searches the text as it arrived: redact() then joins the words and posts them.
        self.assertStops("upload failed: Access\x1b[1m Denied (account 123456789012 is not authorized)\n")

    def test_a_p04_failure_line_stops(self) -> None:
        self.assertStops("FAIL  a PUT without If-None-Match gets 403: expected 403 AccessDenied, got succeeded\n")

    def test_a_p04_pass_line_beside_another_access_denied_stops(self) -> None:
        self.assertStops(
            "pass  a PUT without If-None-Match gets 403: 403 AccessDenied (explicit deny in a resource-based policy)\n"
            "An error occurred (AccessDenied) when calling the PutObject operation: is not authorized\n"
        )

    def test_a_p04_pass_line_that_is_not_the_whole_line_stops(self) -> None:
        self.assertStops("  pass  a PUT gets 403: 403 AccessDenied (explicit deny in a resource-based policy) "
                         "is not authorized\n")

    def test_a_p04_pass_line_whose_case_carries_access_denied_stops(self) -> None:
        self.assertStops("pass  Access Denied for account 123456789012 is not authorized: "
                         "403 AccessDenied (explicit deny in a resource-based policy)\n")

    def test_a_p04_pass_line_with_another_reason_stops(self) -> None:
        self.assertStops("pass  a PUT gets 403: 403 AccessDenied (the spend limit is reached)\n")


class P04CaseLines(Redacts):
    def test_p04s_passing_case_lines_are_posted_as_they_are(self) -> None:
        # verify-release-immutability.sh's own lines, from #63's P-04 comment of 2026-10-27; both
        # forms of the kind of policy S3 names.
        text = (
            "~~~\n"
            "pass  a second PUT with If-None-Match: * gets 412: 412 PreconditionFailed\n"
            "pass  a PUT without If-None-Match gets 403: 403 AccessDenied (explicit deny in a resource-based policy)\n"
            "pass  a plain-HTTP request is refused: 403 AccessDenied (explicit deny in a resource-based policy)\n"
            "pass  the teardown role cannot write: a PUT with If-None-Match: * to a new key gets 403: "
            "403 AccessDenied (no identity-based policy allows it)\n"
            "verify-release-immutability: pass: 23 cases as expected.\n"
            "~~~\n"
        )
        self.assertRedacts(text, text)


class Stream(Redacts):
    def test_the_stream_masks_account_ids_and_arns_and_passes_access_denied_through(self) -> None:
        self.assertRedacts(
            "taskDefinitionArn arn:aws:ecs:us-east-1:123456789012:task-definition/spa-platform-poc:7\n"
            "An error occurred (AccessDeniedException) when calling the DescribeServices operation: "
            "User: arn:aws:sts::123456789012:assumed-role/x/y is not authorized\n"
            "upload failed: Access Denied (account 123456789012)\n",
            "taskDefinitionArn task-definition/spa-platform-poc:7\n"
            "An error occurred (AccessDeniedException) when calling the DescribeServices operation: "
            "User: assumed-role/x/y is not authorized\n"
            "upload failed: Access Denied (account <account>)\n",
            "--stream",
        )

    def test_the_stream_applies_every_rule_to_each_line(self) -> None:
        self.assertRedacts('{"clientId": "3n4b5c6d7e8f9g0h"}\n> Authorization: Bearer abc\n',
                           '{"clientId": "<elided>"}\n> Authorization: Bearer <elided>\n', "--stream")

    def test_the_stream_writes_a_line_before_the_next_one_arrives(self) -> None:
        process = subprocess.Popen([sys.executable, "-I", str(SCRIPT), "--stream"],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            process.stdin.write(b"account 123456789012\n")
            process.stdin.flush()
            # A deadline, so a stream that holds the line fails here instead of hanging the run.
            ready, _, _ = select.select([process.stdout], [], [], 30)
            self.assertTrue(ready, "the stream wrote nothing within 30 seconds of a whole line")
            self.assertEqual(process.stdout.readline(), b"account <account>\n")
        finally:
            process.stdin.close()
            process.wait(timeout=60)
            process.stdout.close()
            process.stderr.close()
        self.assertEqual(process.returncode, 0)

    def test_the_stream_keeps_the_last_four_digits_on_request(self) -> None:
        self.assertRedacts("account 123456789012\n", "account <account-9012>\n",
                           "--stream", "--keep-last-four")


class Usage(unittest.TestCase):
    def test_an_unknown_option_fails_and_writes_nothing(self) -> None:
        done = redact("account 123456789012\n", "--keep-last-five")
        self.assertNotEqual(done.returncode, 0)
        self.assertNotEqual(done.returncode, ACCESS_DENIED_EXIT)
        self.assertEqual(done.stdout, b"")


if __name__ == "__main__":
    unittest.main()
