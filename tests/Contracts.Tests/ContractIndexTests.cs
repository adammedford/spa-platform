using System.Text.Json.Nodes;

namespace Contracts.Tests;

/// <summary>
/// The contracts directory itself: every file the index promises, the draft markers that say what
/// G1b may still change, and the written record of each rule a schema cannot express.
/// </summary>
public sealed class ContractIndexTests
{
    [Theory]
    [MemberData(nameof(EveryContractFile))]
    public void Every_file_the_index_promises_exists_and_says_something(string fileName)
    {
        string path = ContractFiles.Path(fileName);
        Assert.True(File.Exists(path), $"contracts/{fileName} is in the index but not on disk.");
        Assert.True(new FileInfo(path).Length > 200, $"contracts/{fileName} is too short to be a contract.");
    }

    public static TheoryData<string> EveryContractFile() => new(ContractFiles.Files);

    [Theory]
    [MemberData(nameof(EveryProseContract))]
    public void Every_written_contract_names_its_gate(string fileName)
    {
        Assert.Contains("Freezes at:", ContractFiles.ReadText(fileName));
    }

    [Theory]
    [MemberData(nameof(EveryProseContractExportedFromThePlan))]
    public void Every_written_contract_exported_from_the_plan_names_it(string fileName)
    {
        Assert.Contains("docs/plan/02-contracts.md", ContractFiles.ReadText(fileName));
    }

    [Fact]
    public void The_resource_tags_contract_names_the_change_request_and_the_ADR_instead_of_the_plan()
    {
        // The one contract with no plan section behind it: the plan names "the platform tag" three
        // times without defining it. Change request 1.6a raised that, ADR-0013 decided it. The
        // provenance still has to be on the page, so workstream 6 can see where the string came
        // from rather than inferring it from Terraform.
        string text = ContractFiles.ReadText("resource-tags.md");

        Assert.Contains("1.6a-platform-tag-convention.md", text);
        Assert.Contains("ADR-0013", text);
    }

    [Fact]
    public void The_resource_tags_contract_names_the_gateway_as_the_key_rings_ManagedBy_and_cites_274()
    {
        // The gateway writes the key ring's parameters at run time and tags each one ManagedBy =
        // gateway (#274; src/Platform.Hosting/KeyRing.cs, infra/modules/cell/iam.tf). A ManagedBy
        // row naming only terraform and certs.sh reads as if the ring broke the contract (#1016).
        string row = ContractFiles.ReadText("resource-tags.md")
            .Split('\n')
            .Single(line => line.StartsWith("| `ManagedBy` |", StringComparison.Ordinal));

        Assert.Contains("`gateway`", row, StringComparison.Ordinal);
        Assert.Contains("/spa-platform/<cell>/data-protection/", row, StringComparison.Ordinal);
        Assert.Contains("#274", row, StringComparison.Ordinal);
    }

    public static TheoryData<string> EveryProseContract() => new(
        "pipeline.md", "http-contract.md", "request-gate.md", "upstream-contract.md",
        "identity-provider-contract.md", "s3-layout.md", "telemetry.md", "runtime-contract.md",
        "support-statement.md", "resource-tags.md");

    // The project's own prose contracts that came from the plan. The unit's (http-contract.md,
    // upstream-contract.md, identity-provider-contract.md, s3-layout.md, telemetry.md,
    // runtime-contract.md, support-statement.md) name no docs/plan/ path: an adopter reads them without this
    // repository's plan (#1346; contracts/README.md -> "The unit of adoption and the project's
    // own").
    public static TheoryData<string> EveryProseContractExportedFromThePlan() => new(
        "pipeline.md", "request-gate.md");

    [Theory]
    [MemberData(nameof(EverySchema))]
    public void Every_schema_is_draft_2020_12_and_has_an_id_under_the_platform_base(string fileName)
    {
        var schema = ContractFiles.SchemaSource(fileName).AsObject();

        Assert.Equal("https://json-schema.org/draft/2020-12/schema", schema["$schema"]!.GetValue<string>());
        Assert.Equal(
            "https://spa-platform.internal/contracts/" + fileName,
            schema["$id"]!.GetValue<string>());
    }

    public static TheoryData<string> EverySchema() => new(ContractFiles.SchemaFiles);

    [Theory]
    [MemberData(nameof(EverySchema))]
    public void Every_schema_says_which_gate_freezes_it(string fileName)
    {
        var freeze = ContractFiles.SchemaSource(fileName)["x-freeze"]!.AsObject();

        Assert.Equal("G1a", freeze["gate"]!.GetValue<string>());
        Assert.Equal("frozen-at-g1a", freeze["status"]!.GetValue<string>());
    }

    [Fact]
    public void The_oauth_section_of_an_entry_is_marked_frozen_at_G1b()
    {
        // Task I-2 marked the identity parts draft until G1b. Task I-6 folded in the G0 findings
        // (ADR-0017); contracts-v1 records the freeze once tagged on a green main commit. The
        // schema marker records gate provenance; code draft markers are cleared at I-6.
        AssertFrozenAtG1b(ContractFiles.SchemaSource(ContractFiles.RegistrySchema)["$defs"]!["oauth"]!);
        AssertFrozenAtG1b(ContractFiles.SchemaSource(ContractFiles.AppDefinitionSchema)["properties"]!["oauth"]!);
    }

    [Fact]
    public void The_IIdpProfile_names_are_marked_frozen_at_G1b()
    {
        JsonNode profile = ContractFiles.SchemaSource(ContractFiles.PlatformConfigSchema)
            ["properties"]!["Issuers"]!["additionalProperties"]!["properties"]!["Profile"]!;

        AssertFrozenAtG1b(profile);
    }

    [Theory]
    [MemberData(nameof(EverySchema))]
    public void The_G1b_freeze_leaves_no_draft_part_in_any_schema(string fileName)
    {
        // ADR-0017 prepares an empty draft set, including newly added subschemas that have no
        // code counterpart. Reintroducing a draft marker must fail instead of escaping the map.
        Assert.Null(FindDraft(ContractFiles.SchemaSource(fileName)));
    }

    [Theory]
    [InlineData("`revision` must be greater than the live one")]
    [InlineData("`appId` unique in the registry")]
    [InlineData("`host` unique in the registry")]
    [InlineData("`oauth.clientId` unique across apps")]
    [InlineData("`apis[].name` unique within the app")]
    [InlineData("allowed suffix")]
    [InlineData("upstream policy")]
    [InlineData("names an issuer in platform configuration")]
    [InlineData("readable parameter")]
    [InlineData("More than one upstream origin")]
    [InlineData("prefix exists in S3")]
    [InlineData("fingerprint")]
    public void Every_rule_a_schema_cannot_express_is_written_down(string rule)
    {
        // contracts/README.md -> "Rules that JSON Schema cannot express". Each one belongs to the
        // one validation library of task 2.1, so the register has to stay complete.
        string readme = ContractFiles.ReadText("README.md");

        Assert.Contains("Rules that JSON Schema cannot express", readme);
        Assert.Contains(rule, readme, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void The_index_lists_every_file_in_the_directory()
    {
        IEnumerable<string> onDisk = new DirectoryInfo(ContractFiles.Path(string.Empty))
            .EnumerateFiles()
            .Select(file => file.Name)
            .Where(name => name != ".gitkeep");

        Assert.Equal(ContractFiles.Files.Order(), onDisk.Order());
    }

    private static void AssertFrozenAtG1b(JsonNode subschema)
    {
        var freeze = subschema["x-freeze"]!.AsObject();
        Assert.Equal("G1b", freeze["gate"]!.GetValue<string>());
        Assert.Equal("frozen-at-g1b", freeze["status"]!.GetValue<string>());
    }

    private static string? FindDraft(JsonNode? node)
    {
        switch (node)
        {
            case JsonObject objectNode:
                if (objectNode.TryGetPropertyValue("x-freeze", out JsonNode? freeze)
                    && freeze?["status"]?.GetValue<string>() == "draft")
                {
                    return objectNode["title"]?.GetValue<string>() ?? "(untitled)";
                }

                return objectNode.Select(property => FindDraft(property.Value)).FirstOrDefault(found => found is not null);

            case JsonArray arrayNode:
                return arrayNode.Select(FindDraft).FirstOrDefault(found => found is not null);

            default:
                return null;
        }
    }
}
