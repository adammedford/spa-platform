#!/usr/bin/env python3
"""Test companion for tools/scripts/poc/platform-tfvars.sh. Owner: workstream 1.

#470, raised by #242: on the from-nothing run of 2026-10-27 the platform root's terraform.tfvars was
rewritten by hand from the new identity root's outputs and the sample image's current digest, ECR
Public answered the digest lookup with a 429, and the rewrite wrote
`gateway_image = "public.ecr.aws/nginx/nginx-unprivileged@"`. platform-tfvars.sh is that rewrite as
a script, and these cases hold it to the ticket's list: a 429 on the lookup leaves the file byte for
byte as it was; an empty or a short digest is refused, from the lookup or from --sample-digest; a
good run changes exactly the named keys; the other keys and the comments survive.

The doubles, the world they share and the universal every run holds (no output names the account
id, which the identity root's cognito_domain carries) are tools/scripts/cell_doubles.py's: the
terraform double answers the identity root's outputs, and the docker double answers
`docker buildx imagetools inspect` from world["public_images"], or with the status in
faults["imagetools"].

The file each case starts from is the root's own terraform.tfvars.example, read from the tree, with
what an operator has added to it after a first apply: an uncommented gateway_image and an issuers
block from an earlier identity root, each with a comment of its own.

Run: python3 -I tools/scripts/poc/platform_tfvars_tests.py
"""

from __future__ import annotations

import importlib.util
import json
import pathlib
import re
import sys

_spec = importlib.util.spec_from_file_location("cell_doubles", pathlib.Path(__file__).resolve().parent.parent / "cell_doubles.py")
cell = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cell)

import unittest  # noqa: E402

SCRIPT = "poc/platform-tfvars.sh"
# The script reads Terraform and Docker and makes no AWS call of its own, so every case takes the aws
# double off PATH: a call would fail the case rather than be answered. cell_doubles_tests.py reads
# this to expect no aws call in this companion's harvest.
NO_AWS_CALLS = True
EXAMPLE = cell.ROOT / "infra/envs/poc/platform/terraform.tfvars.example"
TFVARS = "infra/envs/poc/platform/terraform.tfvars"

SAMPLE = "public.ecr.aws/nginx/nginx-unprivileged"
SAMPLE_REFERENCE = f"{SAMPLE}:stable-alpine"
CURRENT = "sha256:" + "7" * 64
GIVEN = "sha256:" + "8" * 64
OLD_IMAGE = f"{SAMPLE}@sha256:" + "5" * 64
OLD_AUTHORITY = f"https://cognito-idp.{cell.REGION}.amazonaws.com/{cell.REGION}_OLDPOOL"
OLD_ORIGIN = "https://spa-platform-poc-old.auth.us-east-2.amazoncognito.com"

# What an operator's file holds after a first apply: the example, its gateway_image filled in below
# the commented line it came from, and an issuers block from an earlier identity root.
OPERATOR_ADDITIONS = f"""
# Pinned on 2026-10-24.
gateway_image = "{OLD_IMAGE}"

# From the identity root's outputs (#242).
issuers = {{
  "cognito-poc" = {{
    # authority is the identity root's issuer output.
    authority      = "{OLD_AUTHORITY}"
    profile        = "cognito"
    browser_origin = "{OLD_ORIGIN}" # https:// plus cognito_domain
  }}
}}
"""


def operator_file() -> str:
    return EXAMPLE.read_text() + OPERATOR_ADDITIONS


def setUpModule():
    cell.bash_banner("platform_tfvars_tests")


class Tfvars(cell.CompanionTestCase):

    def case(self, content: str | None = None, *, digest: str | None = CURRENT) -> cell.Case:
        world = cell.default_world()
        if digest is not None:
            world["public_images"] = {SAMPLE_REFERENCE: digest}
        case = cell.Case(self, world=world)
        case.remove("aws")
        if content is not None:
            path = case.repo / TFVARS
            path.write_text(content)
        return case

    def tfvars(self, case: cell.Case) -> bytes:
        return (case.repo / TFVARS).read_bytes()

    def neighbours(self, case: cell.Case) -> list[str]:
        """Every file in the platform root's directory: a temporary file left there is a failure too."""
        return sorted(path.name for path in (case.repo / TFVARS).parent.iterdir())

    def issuer(self) -> str:
        return cell.default_world()["roots"]["idp"]["issuer"]

    def origin(self) -> str:
        return "https://" + cell.default_world()["roots"]["idp"]["cognito_domain"]

    def assertUnchanged(self, case: cell.Case, before: bytes, result: cell.Result, status: int):
        self.assertEqual(status, result.status, result.output)
        self.assertEqual(before, self.tfvars(case), "the file changed although the run failed")
        self.assertEqual(["terraform.tfvars"], self.neighbours(case), "the run left a file beside terraform.tfvars")
        self.assertNoUnexpectedCall(case)
        # A refusal names keys and lookups, never a value: the identity root's outputs, as the world
        # holds them for this case, and the values already in the file.
        idp = case.world["roots"]["idp"]
        for value in (idp["issuer"], idp["cognito_domain"], OLD_AUTHORITY, OLD_ORIGIN, OLD_IMAGE):
            if value:
                self.assertNotIn(value, result.output)


class AFailedOrMalformedLookupLeavesTheFileAsItWas(Tfvars):

    def test_a_429_on_the_digest_lookup_leaves_the_file_byte_identical_and_names_the_lookup(self):
        case = self.case(operator_file())
        case.world["faults"]["imagetools"] = 429
        case.save()
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn(f"the digest lookup of {SAMPLE_REFERENCE}", result.stderr)
        self.assertIn("429", result.stderr)
        self.assertEqual([["buildx", "imagetools", "inspect", "--format", "{{json .Manifest}}", SAMPLE_REFERENCE]],
                         [call["argv"] for call in case.calls("docker")])

    def test_an_empty_digest_from_the_lookup_is_refused(self):
        case = self.case(operator_file(), digest="")
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn(f"the digest lookup of {SAMPLE_REFERENCE}", result.stderr)

    def test_a_short_digest_from_the_lookup_is_refused(self):
        case = self.case(operator_file(), digest="sha256:517607ae")
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn(f"the digest lookup of {SAMPLE_REFERENCE}", result.stderr)

    # #1015: in sitting D the human had to find the digest the file already pinned to pass it back.
    def assertPinnedAdvice(self, result: cell.Result, digest: str):
        self.assertIn(f"tools/scripts/poc/platform-tfvars.sh --sample-digest {digest}", result.stderr)
        self.assertNotIn("Try again later, or pass --sample-digest.", result.stderr)

    def assertPlainAdvice(self, result: cell.Result):
        self.assertIn("Try again later, or pass --sample-digest.", result.stderr)
        self.assertNotIn("platform-tfvars.sh --sample-digest", result.stderr)

    def test_a_failed_lookup_names_the_digest_the_file_already_pins(self):
        pinned = OLD_IMAGE.split("@", 1)[1]
        for fault, digest in (("429", CURRENT), ("empty", ""), ("short", "sha256:517607ae")):
            with self.subTest(fault=fault):
                case = self.case(operator_file(), digest=digest)
                if fault == "429":
                    case.world["faults"]["imagetools"] = 429
                    case.save()
                before = self.tfvars(case)
                result = case.run(SCRIPT)
                self.assertUnchanged(case, before, result, 1)
                self.assertIn(f"the digest lookup of {SAMPLE_REFERENCE}", result.stderr)
                self.assertPinnedAdvice(result, pinned)

    def test_a_failed_lookup_with_no_sample_pin_gives_the_plain_retry_advice(self):
        other = "123456789012.dkr.ecr.us-east-2.amazonaws.com/gateway@sha256:" + "6" * 64
        files = {
            # The example's own commented line is no pin.
            "the bare example": EXAMPLE.read_text(),
            # A digest of another repository is not the sample image's to reuse.
            "another repository": operator_file().replace(OLD_IMAGE, other),
            # A tag is no digest.
            "a tag": operator_file().replace(OLD_IMAGE, SAMPLE_REFERENCE),
            # A short or upper-case digest is no full one: --sample-digest would refuse it with exit 2.
            "a short pin": operator_file().replace(OLD_IMAGE, f"{SAMPLE}@sha256:517607ae"),
            "an upper-case pin": operator_file().replace(OLD_IMAGE, f"{SAMPLE}@sha256:" + "A" * 64),
            # Two pins: which one Terraform keeps is not this script's to guess.
            "set twice": operator_file() + f'gateway_image = "{SAMPLE}@{GIVEN}"\n',
        }
        for name, content in files.items():
            with self.subTest(file=name):
                case = self.case(content)
                case.world["faults"]["imagetools"] = 429
                case.save()
                before = self.tfvars(case)
                result = case.run(SCRIPT)
                self.assertEqual(1, result.status, result.output)
                self.assertEqual(before, self.tfvars(case))
                self.assertPlainAdvice(result)
                self.assertNotIn("6" * 64, result.output)

    def test_an_empty_or_short_sample_digest_is_refused_before_any_lookup(self):
        for given in ("", "sha256:", "sha256:517607ae", "517607ae" * 8, "sha256:" + "A" * 64):
            with self.subTest(given=given):
                case = self.case(operator_file())
                before = self.tfvars(case)
                result = case.run(SCRIPT, "--sample-digest", given)
                self.assertUnchanged(case, before, result, 2)
                self.assertIn("--sample-digest", result.stderr)
                self.assertEqual([], case.calls(), "a refused digest still made a call")

    def test_an_identity_root_with_no_outputs_leaves_the_file_unchanged(self):
        case = self.case(operator_file())
        case.world["faults"]["output idp"] = True
        case.save()
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn("the identity root's issuer output", result.stderr)

    def test_a_malformed_identity_output_leaves_the_file_unchanged(self):
        for name, value in (("issuer", "http://cognito-idp.example/pool"), ("issuer", ""),
                            ("cognito_domain", "https://already-a-url.example"), ("cognito_domain", "")):
            with self.subTest(name=name, value=value):
                case = self.case(operator_file())
                case.world["roots"]["idp"][name] = value
                case.save()
                before = self.tfvars(case)
                result = case.run(SCRIPT)
                self.assertUnchanged(case, before, result, 1)
                self.assertIn(f"the identity root's {name} output", result.stderr)

    def test_a_missing_file_is_refused_and_not_created(self):
        case = self.case(None)
        result = case.run(SCRIPT)
        self.assertEqual(2, result.status, result.output)
        self.assertFalse((case.repo / TFVARS).exists())
        self.assertIn("terraform.tfvars.example", result.stderr)

    def test_an_issuers_block_the_script_cannot_read_is_left_alone(self):
        # A block whose cognito-poc entry sets authority twice: which one Terraform would keep is not
        # this script's to guess, so it refuses rather than edit one of them.
        content = operator_file().replace(
            '    profile        = "cognito"\n', f'    profile        = "cognito"\n    authority = "{OLD_AUTHORITY}"\n')
        case = self.case(content)
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn("authority", result.stderr)


class AGoodRunChangesExactlyTheNamedKeys(Tfvars):

    def test_the_operator_s_file_changes_in_the_named_values_and_nowhere_else(self):
        start = operator_file()
        case = self.case(start)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        expected = (start
                    .replace(f'gateway_image = "{OLD_IMAGE}"', f'gateway_image = "{SAMPLE}@{CURRENT}"')
                    .replace(f'authority      = "{OLD_AUTHORITY}"', f'authority      = "{self.issuer()}"')
                    .replace(f'browser_origin = "{OLD_ORIGIN}"', f'browser_origin = "{self.origin()}"'))
        self.assertNotEqual(start, expected)
        self.assertEqual(expected, self.tfvars(case).decode())
        self.assertEqual(["terraform.tfvars"], self.neighbours(case))
        # health_check_path is already "/" in the example, so it is named as unchanged.
        self.assertIn('changed: gateway_image, issuers["cognito-poc"].authority, issuers["cognito-poc"].browser_origin',
                      result.stdout)
        self.assertIn("unchanged: health_check_path", result.stdout)

    def test_it_prints_the_sample_digest_and_no_other_value(self):
        case = self.case(operator_file())
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertIn(CURRENT, result.stdout)
        # The account id in cognito_domain is Case.run's universal; these are the rest of each value.
        for value in (self.issuer(), self.origin(), cell.default_world()["roots"]["idp"]["cognito_domain"],
                      f"{cell.REGION}_EXAMPLE", OLD_AUTHORITY, OLD_ORIGIN, OLD_IMAGE):
            self.assertNotIn(value, result.output)

    def test_a_given_sample_digest_is_written_with_no_lookup(self):
        case = self.case(operator_file())
        case.remove("docker")
        result = case.run(SCRIPT, "--sample-digest", GIVEN)
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        self.assertIn(f'\ngateway_image = "{SAMPLE}@{GIVEN}"\n', self.tfvars(case).decode())
        self.assertEqual([], case.calls("docker"))

    def test_the_bare_example_gains_the_three_values_and_keeps_every_line_in_order(self):
        start = EXAMPLE.read_text()
        self.assertIsNone(re.search(r"(?m)^gateway_image\s*=", start), "the example now sets gateway_image")
        self.assertIsNone(re.search(r"(?m)^issuers\s*=", start), "the example now sets issuers")
        case = self.case(start.replace('health_check_path = "/"', 'health_check_path = "/readyz"'))
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        after = self.tfvars(case).decode()
        # Every line of the example survives, in order, with the three values among them.
        lines = after.splitlines()
        position = 0
        for line in start.splitlines():
            if line.startswith("health_check_path"):
                line = 'health_check_path = "/"'
            position = lines.index(line, position) + 1
        # The pin goes under the commented line that says where it belongs.
        commented = next(index for index, line in enumerate(lines) if line.startswith("# gateway_image"))
        self.assertEqual(f'gateway_image = "{SAMPLE}@{CURRENT}"', lines[commented + 1])
        self.assertIn(
            f'issuers = {{\n  "cognito-poc" = {{\n    authority      = "{self.issuer()}"\n'
            f'    profile        = "cognito"\n    browser_origin = "{self.origin()}"\n  }}\n}}\n', after)
        self.assertIn("changed: gateway_image, health_check_path, issuers", result.stdout)

    def test_a_second_run_changes_nothing_and_says_so(self):
        case = self.case(operator_file())
        self.assertEqual(0, case.run(SCRIPT).status)
        once = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertEqual(once, self.tfvars(case))
        self.assertNotIn("changed:", result.stdout.replace("unchanged:", ""))

    def test_the_file_keeps_its_mode(self):
        case = self.case(operator_file())
        (case.repo / TFVARS).chmod(0o640)
        self.assertEqual(0, case.run(SCRIPT).status)
        self.assertEqual(0o640, (case.repo / TFVARS).stat().st_mode & 0o777)


# #1397, raised by #1395's triage: #1168 put the tunnel's hop behind bastion = true, off by default,
# and deploy.sh and tunnel.sh refuse a cell without it, but nothing wrote it, so a from-nothing run
# that followed this script reached deploy.sh with no hop and the image pinned by hand.
OLD_BASTION_IMAGE = f"{SAMPLE}@sha256:" + "4" * 64

# What an operator's file holds once the hop has been set by hand: bastion off again, and an older
# bastion image, each under the example's commented line for it and with a comment of its own.
BASTION_ADDITIONS = {
    "# bastion       = true\n": "# bastion       = true\nbastion = false # off between sittings\n",
    "# bastion_image = ": f'bastion_image = "{OLD_BASTION_IMAGE}" # pinned by hand\n# bastion_image = ',
}


def operator_file_with_bastion() -> str:
    text = operator_file()
    for old, new in BASTION_ADDITIONS.items():
        assert text.count(old) == 1, f"the example no longer has one {old!r}"
        text = text.replace(old, new)
    return text


class BastionWritesTheHopAndItsPin(Tfvars):

    def test_the_bare_example_gains_both_keys_under_their_commented_lines(self):
        start = EXAMPLE.read_text()
        self.assertIsNone(re.search(r"(?m)^bastion(_image)?\s*=", start), "the example now sets a bastion key")
        case = self.case(start)
        result = case.run(SCRIPT, "--bastion")
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        lines = self.tfvars(case).decode().splitlines()
        hop = next(index for index, line in enumerate(lines) if line.startswith("# bastion "))
        self.assertEqual("bastion = true", lines[hop + 1])
        pin = next(index for index, line in enumerate(lines) if line.startswith("# bastion_image"))
        # The same digest gateway_image is pinned by.
        self.assertEqual(f'bastion_image = "{SAMPLE}@{CURRENT}"', lines[pin + 1])
        self.assertIn(f'gateway_image = "{SAMPLE}@{CURRENT}"', lines)
        self.assertIn("changed: gateway_image, issuers, bastion, bastion_image", result.stdout)
        self.assertEqual(["terraform.tfvars"], self.neighbours(case))

    def test_keys_the_file_sets_change_in_place_and_keep_their_comments(self):
        start = operator_file_with_bastion()
        case = self.case(start)
        result = case.run(SCRIPT, "--bastion")
        self.assertEqual(0, result.status, result.output)
        expected = (start
                    .replace(f'gateway_image = "{OLD_IMAGE}"', f'gateway_image = "{SAMPLE}@{CURRENT}"')
                    .replace(f'authority      = "{OLD_AUTHORITY}"', f'authority      = "{self.issuer()}"')
                    .replace(f'browser_origin = "{OLD_ORIGIN}"', f'browser_origin = "{self.origin()}"')
                    .replace("bastion = false # off", "bastion = true # off")
                    .replace(f'bastion_image = "{OLD_BASTION_IMAGE}"', f'bastion_image = "{SAMPLE}@{CURRENT}"'))
        self.assertEqual(expected, self.tfvars(case).decode())
        self.assertIn("bastion, bastion_image", result.stdout)
        self.assertNotIn(OLD_BASTION_IMAGE, result.output)

    def test_a_given_sample_digest_pins_the_bastion_too(self):
        case = self.case(EXAMPLE.read_text())
        case.remove("docker")
        result = case.run(SCRIPT, "--bastion", "--sample-digest", GIVEN)
        self.assertEqual(0, result.status, result.output)
        self.assertEqual([], case.calls("docker"))
        after = self.tfvars(case).decode()
        self.assertIn(f'\nbastion_image = "{SAMPLE}@{GIVEN}"\n', after)
        self.assertIn(f'\ngateway_image = "{SAMPLE}@{GIVEN}"\n', after)

    def test_a_second_run_changes_nothing_and_says_so(self):
        for name, start in (("the bare example", EXAMPLE.read_text()), ("the operator's file", operator_file_with_bastion())):
            with self.subTest(file=name):
                case = self.case(start)
                self.assertEqual(0, case.run(SCRIPT, "--bastion").status)
                once = self.tfvars(case)
                result = case.run(SCRIPT, "--bastion")
                self.assertEqual(0, result.status, result.output)
                self.assertEqual(once, self.tfvars(case))
                self.assertNotIn("changed:", result.stdout.replace("unchanged:", ""))
                self.assertIn("bastion, bastion_image", result.stdout)

    def test_a_failed_lookup_leaves_the_file_byte_identical(self):
        for name, start in (("the bare example", EXAMPLE.read_text()), ("the operator's file", operator_file_with_bastion())):
            for fault, digest in (("429", CURRENT), ("empty", ""), ("short", "sha256:517607ae")):
                with self.subTest(file=name, fault=fault):
                    case = self.case(start, digest=digest)
                    if fault == "429":
                        case.world["faults"]["imagetools"] = 429
                        case.save()
                    before = self.tfvars(case)
                    result = case.run(SCRIPT, "--bastion")
                    self.assertUnchanged(case, before, result, 1)
                    self.assertIn(f"the digest lookup of {SAMPLE_REFERENCE}", result.stderr)
                    self.assertNotIn(OLD_BASTION_IMAGE, result.output)

    def test_a_bastion_key_in_a_shape_it_does_not_edit_is_left_alone(self):
        start = operator_file_with_bastion()
        files = {
            # A string is no bool: Terraform would convert it, but this script writes only the bool.
            "a quoted bastion": start.replace("bastion = false #", 'bastion = "false" #'),
            "an expression": start.replace("bastion = false #", "bastion = !false #"),
            "bastion set twice": start + "bastion = false\n",
            "bastion_image set twice": start + f'bastion_image = "{OLD_BASTION_IMAGE}"\n',
            "an interpolated bastion_image": start.replace(f'"{OLD_BASTION_IMAGE}"', '"${var.image}"'),
        }
        for name, content in files.items():
            with self.subTest(file=name):
                case = self.case(content)
                before = self.tfvars(case)
                result = case.run(SCRIPT, "--bastion")
                self.assertUnchanged(case, before, result, 1)
                self.assertIn("bastion", result.stderr)


class WithoutBastionNeitherKeyIsWritten(Tfvars):

    def test_the_bare_example_gains_no_bastion_key(self):
        case = self.case(EXAMPLE.read_text())
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertIsNone(re.search(r"(?m)^bastion(_image)?\s*=", self.tfvars(case).decode()))
        self.assertNotIn("bastion", result.stdout)

    def test_keys_the_file_sets_are_left_as_they_are(self):
        start = operator_file_with_bastion()
        case = self.case(start)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        after = self.tfvars(case).decode()
        self.assertIn("\nbastion = false # off between sittings\n", after)
        self.assertIn(f'\nbastion_image = "{OLD_BASTION_IMAGE}" # pinned by hand\n', after)
        self.assertNotIn("bastion", result.stdout)

    def test_a_bastion_key_it_does_not_edit_does_not_stop_the_run(self):
        # Without the option the script reads no bastion key, so a shape it would refuse is no concern.
        start = operator_file_with_bastion() + "bastion = false\n"
        case = self.case(start)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertTrue(self.tfvars(case).decode().endswith("bastion = false\n"))


# #1380: the sample image runs as uid 101 and writes under /tmp, which the gateway's read-only root
# mounts root-owned 0755, so the sample's first apply needs gateway_writable_root = true
# (infra/modules/cell/variables.tf). deploy.sh applies the gateway with false and records it in
# images.auto.tfvars, which Terraform loads after this file, so this file's true never reaches it.
class TheSampleGetsAWritableRoot(Tfvars):

    def test_a_file_without_the_key_gains_it_as_true(self):
        start = EXAMPLE.read_text().replace("gateway_writable_root = true\n", "")
        self.assertIsNone(re.search(r"(?m)^gateway_writable_root\s*=", start), "the example sets it twice")
        case = self.case(start)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertIn("\ngateway_writable_root = true\n", self.tfvars(case).decode())
        self.assertRegex(result.stdout, r"changed: [^\n]*gateway_writable_root")

    def test_a_false_left_by_hand_is_set_back_to_true_in_place(self):
        start = operator_file().replace("gateway_writable_root = true\n", "gateway_writable_root = false # by hand\n")
        self.assertIn("gateway_writable_root = false # by hand\n", start)
        case = self.case(start)
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        after = self.tfvars(case).decode()
        self.assertIn("\ngateway_writable_root = true # by hand\n", after)
        self.assertEqual(1, len(re.findall(r"(?m)^gateway_writable_root\s*=", after)))
        self.assertRegex(result.stdout, r"changed: [^\n]*gateway_writable_root")

    def test_the_example_already_says_true_so_it_is_named_unchanged(self):
        case = self.case(operator_file())
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertRegex(result.stdout, r"unchanged: [^\n]*gateway_writable_root")

    def test_a_quoted_value_is_refused_and_the_file_left_as_it_was(self):
        case = self.case(operator_file().replace("gateway_writable_root = true\n", 'gateway_writable_root = "true"\n'))
        before = self.tfvars(case)
        result = case.run(SCRIPT)
        self.assertUnchanged(case, before, result, 1)
        self.assertIn("gateway_writable_root", result.stderr)


# #1790: the compromise drill's three inputs (#1246 Q3, Q4). drill_image is the public AWS CLI image by
# digest, looked up as the sample image's is, and drill_script is tools/scripts/drill-task.sh's text, in
# drill.auto.tfvars.json beside the file, so the drill's task definition revision fixes what ran.
CLI = "public.ecr.aws/aws-cli/aws-cli"
CLI_REFERENCE = f"{CLI}:latest"
CLI_DIGEST = "sha256:" + "c" * 64
DRILL_JSON = "infra/envs/poc/platform/drill.auto.tfvars.json"


class DrillWritesTheDrillsInputs(Tfvars):

    def drill_case(self, content: str | None = None, *, cli: str | None = CLI_DIGEST) -> cell.Case:
        case = self.case(content if content is not None else operator_file())
        if cli is not None:
            case.world["public_images"][CLI_REFERENCE] = cli
        case.save()
        return case

    def script_text(self, case: cell.Case) -> str:
        return case.script("drill-task.sh").read_text()

    def drill_json(self, case: cell.Case) -> pathlib.Path:
        return case.repo / DRILL_JSON

    def test_the_file_gains_drill_and_the_image_by_digest_and_the_script_goes_beside_it_whole(self):
        case = self.drill_case()
        result = case.run(SCRIPT, "--drill")
        self.assertEqual(0, result.status, result.output)
        self.assertNoUnexpectedCall(case)
        after = self.tfvars(case).decode()
        self.assertEqual(["drill = true"], re.findall(r"(?m)^drill\s*=.*$", after))
        self.assertEqual([f'drill_image = "{CLI}@{CLI_DIGEST}"'], re.findall(r"(?m)^drill_image\s*=.*$", after))
        # Under the example's commented line for each, where the example has one.
        lines = after.splitlines()
        for key, line in (("drill", "drill = true"), ("drill_image", f'drill_image = "{CLI}@{CLI_DIGEST}"')):
            commented = [index for index, text in enumerate(lines) if re.match(rf"^#\s*{key}\s*=", text)]
            if commented:
                self.assertEqual(line, lines[commented[0] + 1])
        # The script's text, exactly, as the one value of the JSON file.
        self.assertEqual({"drill_script": self.script_text(case)}, json.loads(self.drill_json(case).read_text()))
        self.assertEqual(["drill.auto.tfvars.json", "terraform.tfvars"], self.neighbours(case))
        self.assertRegex(result.stdout, r"changed: [^\n]*drill, drill_image, drill_script")
        self.assertIn(CLI_DIGEST, result.stdout)
        self.assertEqual([["buildx", "imagetools", "inspect", "--format", "{{json .Manifest}}", SAMPLE_REFERENCE],
                          ["buildx", "imagetools", "inspect", "--format", "{{json .Manifest}}", CLI_REFERENCE]],
                         [call["argv"] for call in case.calls("docker")])

    def test_the_script_s_interpolation_and_quotes_reach_the_json_unchanged(self):
        # The text Terraform would read as interpolation in a .tfvars string is in the script; JSON keeps it.
        case = self.drill_case()
        self.assertEqual(0, case.run(SCRIPT, "--drill").status)
        text = self.script_text(case)
        for fragment in ("${NEEDED}", '"$DRILL_B_BUCKET"', "\\", "%{http_code}"):
            self.assertTrue(fragment in text, f"drill-task.sh no longer holds {fragment!r}")
        self.assertEqual(text, json.loads(self.drill_json(case).read_bytes())["drill_script"])

    def test_a_given_drill_digest_is_written_with_no_lookup_for_it(self):
        case = self.drill_case(cli=None)
        result = case.run(SCRIPT, "--drill", "--drill-digest", GIVEN)
        self.assertEqual(0, result.status, result.output)
        self.assertIn(f'\ndrill_image = "{CLI}@{GIVEN}"\n', self.tfvars(case).decode())
        self.assertEqual([SAMPLE_REFERENCE], [call["argv"][-1] for call in case.calls("docker")])

    def test_a_failed_or_malformed_lookup_of_the_cli_image_leaves_both_files_as_they_were(self):
        for name, digest in (("not found", None), ("empty", ""), ("short", "sha256:517607ae")):
            with self.subTest(lookup=name):
                case = self.drill_case(cli=digest)
                before = self.tfvars(case)
                result = case.run(SCRIPT, "--drill")
                self.assertUnchanged(case, before, result, 1)
                self.assertIn(f"the digest lookup of {CLI_REFERENCE}", result.stderr)
                self.assertFalse(self.drill_json(case).exists())

    def test_a_malformed_drill_digest_or_one_without_drill_is_refused_before_any_lookup(self):
        for args in (("--drill", "--drill-digest", "sha256:517607ae"), ("--drill", "--drill-digest", ""),
                     ("--drill-digest", GIVEN)):
            with self.subTest(args=args):
                case = self.drill_case()
                before = self.tfvars(case)
                result = case.run(SCRIPT, *args)
                self.assertUnchanged(case, before, result, 2)
                self.assertIn("--drill-digest", result.stderr)
                self.assertEqual([], case.calls())

    def test_a_second_run_changes_nothing_and_says_so(self):
        case = self.drill_case()
        self.assertEqual(0, case.run(SCRIPT, "--drill").status)
        once = (self.tfvars(case), self.drill_json(case).read_bytes())
        result = case.run(SCRIPT, "--drill")
        self.assertEqual(0, result.status, result.output)
        self.assertEqual(once, (self.tfvars(case), self.drill_json(case).read_bytes()))
        self.assertNotIn("changed:", result.stdout.replace("unchanged:", ""))
        self.assertRegex(result.stdout, r"unchanged: [^\n]*drill, drill_image, drill_script")

    def test_an_older_script_in_the_json_is_replaced_whole(self):
        case = self.drill_case()
        self.drill_json(case).write_text(json.dumps({"drill_script": "echo an older drill", "other": 1}))
        result = case.run(SCRIPT, "--drill")
        self.assertEqual(0, result.status, result.output)
        self.assertEqual({"drill_script": self.script_text(case)}, json.loads(self.drill_json(case).read_text()))
        self.assertRegex(result.stdout, r"changed: [^\n]*drill_script")

    def test_a_drill_key_in_a_shape_it_does_not_edit_leaves_both_files_alone(self):
        files = {
            "a quoted drill": operator_file() + 'drill = "true"\n',
            "drill set twice": operator_file() + "drill = false\ndrill = false\n",
            "an interpolated drill_image": operator_file() + 'drill_image = "${var.image}"\n',
        }
        for name, content in files.items():
            with self.subTest(file=name):
                case = self.drill_case(content)
                before = self.tfvars(case)
                result = case.run(SCRIPT, "--drill")
                self.assertUnchanged(case, before, result, 1)
                self.assertIn("drill", result.stderr)
                self.assertFalse(self.drill_json(case).exists())

    def test_drill_without_the_task_script_is_refused_and_writes_nothing(self):
        case = self.drill_case()
        case.script("drill-task.sh").unlink()
        before = self.tfvars(case)
        result = case.run(SCRIPT, "--drill")
        self.assertUnchanged(case, before, result, 2)
        self.assertIn("there is no tools/scripts/drill-task.sh to write as drill_script", result.stderr)
        self.assertFalse(self.drill_json(case).exists())

    def test_without_drill_neither_file_gains_a_drill_input(self):
        case = self.drill_case()
        result = case.run(SCRIPT)
        self.assertEqual(0, result.status, result.output)
        self.assertIsNone(re.search(r"(?m)^drill(_image)?\s*=", self.tfvars(case).decode()))
        self.assertFalse(self.drill_json(case).exists())
        self.assertNotIn("drill", result.stdout)
        self.assertEqual([SAMPLE_REFERENCE], [call["argv"][-1] for call in case.calls("docker")])


if __name__ == "__main__":
    sys.exit(cell.main("platform_tfvars_tests"))
