using System.Text.Json.Nodes;

namespace Contracts.Tests;

/// <summary>
/// Every <c>schemaVersion</c> the registry schema accepts has its canonical document in
/// <c>contracts/registry-corpus/</c> (ADR-0047 decision 3). A schema widened with no document would
/// leave nothing to hold a later build's reading of that version to.
/// </summary>
public sealed class RegistryCorpusTests
{
    [Fact]
    public void Every_schemaVersion_the_schema_accepts_has_a_document_the_schema_validates()
    {
        Assert.Empty(Problems(Accepted(ContractFiles.SchemaSource(ContractFiles.RegistrySchema)), Document));
    }

    // The rule on inputs that break it, one at a time: the tracked files satisfy it, so they alone
    // cannot show that it catches anything (CODING_STANDARDS.md, "An assertion must be able to fail").

    [Fact]
    public void A_schemaVersion_with_no_document_is_a_problem()
    {
        int next = Accepted(ContractFiles.SchemaSource(ContractFiles.RegistrySchema)).Max() + 1;

        string problem = Assert.Single(Problems([.. Enumerable.Range(1, next)], Document));

        Assert.Equal($"schemaVersion {next} has no document {FileName(next)}.", problem);
    }

    [Fact]
    public void A_document_the_schema_refuses_is_a_problem()
    {
        string problem = Assert.Single(Problems([1, 2], version => Changed(version, document => document.Remove("revision"))));

        Assert.StartsWith($"{FileName(1)} fails {ContractFiles.RegistrySchema}:", problem, StringComparison.Ordinal);
    }

    [Fact]
    public void A_document_that_declares_another_schemaVersion_is_a_problem()
    {
        // Valid by the schema, since a document with no fragments may declare 1 or 2.
        string problem = Assert.Single(Problems([1, 2], version => Changed(version, document => document["schemaVersion"] = 2)));

        Assert.Equal($"{FileName(1)} declares schemaVersion 2.", problem);
    }

    [Theory]
    [InlineData]
    [InlineData(2)]
    [InlineData(1, 3)]
    [InlineData(0, 1)]
    public void A_set_that_is_not_1_to_its_maximum_is_a_problem(params int[] accepted)
    {
        Assert.Contains(
            $"the schema accepts [{string.Join(", ", accepted)}], which is not 1 to its maximum.",
            Problems(accepted, Document));
    }

    [Theory]
    [InlineData("""{ "enum": [1, 2, 3] }""", new[] { 1, 2, 3 })]
    [InlineData("""{ "const": 1 }""", new[] { 1 })]
    public void The_accepted_values_are_read_from_enum_or_const(string schemaVersion, int[] expected)
    {
        JsonObject schema = new() { ["properties"] = new JsonObject { ["schemaVersion"] = JsonNode.Parse(schemaVersion) } };

        Assert.Equal(expected, Accepted(schema));
    }

    /// <summary>The integers <c>/properties/schemaVersion</c> accepts, by its <c>enum</c> or its <c>const</c>.</summary>
    private static int[] Accepted(JsonNode schema)
    {
        JsonNode schemaVersion = schema["properties"]!["schemaVersion"]!;
        return schemaVersion["enum"] is JsonArray values
            ? [.. values.Select(value => value!.GetValue<int>())]
            : [schemaVersion["const"]!.GetValue<int>()];
    }

    /// <summary>What is wrong with the corpus, given the accepted values and where each document is found.</summary>
    private static List<string> Problems(int[] accepted, Func<int, JsonNode?> documentFor)
    {
        List<string> problems = [];
        int[] ordered = [.. accepted.Order()];
        if (ordered.Length == 0 || !ordered.SequenceEqual(Enumerable.Range(1, ordered.Length)))
        {
            problems.Add($"the schema accepts [{string.Join(", ", accepted)}], which is not 1 to its maximum.");
        }

        foreach (int version in Enumerable.Range(1, ordered.LastOrDefault()))
        {
            JsonNode? document = documentFor(version);
            if (document is null)
            {
                problems.Add($"schemaVersion {version} has no document {FileName(version)}.");
                continue;
            }

            (bool isValid, string report) = ContractFiles.Evaluate(ContractFiles.RegistrySchema, document);
            if (!isValid)
            {
                problems.Add($"{FileName(version)} fails {ContractFiles.RegistrySchema}: {report}");
            }
            else if (document["schemaVersion"]!.GetValue<int>() != version)
            {
                problems.Add($"{FileName(version)} declares schemaVersion {document["schemaVersion"]}.");
            }
        }

        return problems;
    }

    private static string FileName(int version) => $"registry-corpus/schema-version-{version}.example.json";

    private static JsonNode? Document(int version) =>
        File.Exists(ContractFiles.Path(FileName(version))) ? ContractFiles.Example(FileName(version)) : null;

    /// <summary>The tracked documents, with the first one changed.</summary>
    private static JsonNode? Changed(int version, Action<JsonObject> change)
    {
        JsonNode? document = Document(version);
        if (version == 1)
        {
            change(document!.AsObject());
        }

        return document;
    }
}
