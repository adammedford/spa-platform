using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// N-46's reads of the session record (#1005 O13: "the session record's version before and after"), through
/// the AWS CLI: a page's session by its <c>session_ref</c>, from the gateway's request line for a request the
/// page sent with a trace the drive chose, and that session's item's <c>version</c> from the cell's session
/// table. The item's key is the SHA-256 of the session key in lowercase hex
/// (src/Platform.Identity/DynamoDbSessionTable.cs, <c>HashOf</c>), and <c>session_ref</c> its first 12
/// characters (src/Platform.Abstractions/SessionRef.cs), so a reference finds its item by that prefix. Only
/// <c>version</c> is projected: no key, ticket or token is read. A chain step's own request line, read by its
/// session and its window, gives the rule it was answered under.
/// </summary>
public sealed class SessionVersions(Cell cell, string table, ICommandRunner runner)
{
    /// <summary>How long a request line may take to reach CloudWatch before the reference is given up as unread.</summary>
    public TimeSpan LineWait { get; init; } = TimeSpan.FromMinutes(2);

    /// <summary>The poll of the wait for a request line; shorter in a test.</summary>
    public TimeSpan PollEvery { get; init; } = TimeSpan.FromSeconds(3);

    /// <summary>The <c>session_ref</c> on the gateway's request line of the trace <paramref name="traceId"/>, sent from <paramref name="since"/>; null when the line carries none or never came.</summary>
    public async Task<string?> RefOfAsync(string traceId, DateTimeOffset since, CancellationToken ct)
    {
        try
        {
            JsonElement line = await new CellAws(cell, runner) { PollEvery = PollEvery }.WaitForGatewayLineAsync(since,
                each => Field(each, "msg") == "request" && Field(each, "trace_id") == traceId && Field(each, "session_ref") is not null,
                LineWait, "the request line of the page's session read", ct);
            return Field(line, "session_ref");
        }
        catch (TimeoutException)
        {
            return null;
        }
    }

    /// <summary>
    /// The gateway's request line of the <c>/bff/chain</c> step a page sent on the session <paramref name="sessionRef"/>
    /// between <paramref name="from"/> and <paramref name="until"/>: its <c>rule</c>, or a line with none; null when no
    /// such line came. A navigation carries no trace the drive chose, so the step's line is the one of its session on
    /// route <c>bff</c> answered 302 inside the window. The cookie handler references every request that presents a
    /// session cookie (src/Platform.Identity/AppSessions.cs, <c>ResolveAsync</c>), so a refused step's line carries the
    /// sending page's <c>session_ref</c>, and a refusal, a replay and a challenge all answer 302
    /// (src/Platform.Identity/BffFragments.cs, <c>ChainAsync</c>). The line carries no path, so the window, not the
    /// route, keeps the session's other <c>/bff</c> redirects out.
    /// </summary>
    public async Task<ChainStepLine?> StepLineAsync(string sessionRef, DateTimeOffset from, DateTimeOffset until, CancellationToken ct)
    {
        try
        {
            JsonElement line = await new CellAws(cell, runner) { PollEvery = PollEvery }.WaitForGatewayLineAsync(from,
                each => Field(each, "msg") == "request" && Field(each, "route") == "bff" && Status(each) == 302 && Field(each, "session_ref") == sessionRef
                    && At(each) is { } at && at >= from && at <= until,
                LineWait, "the request line of the page's chain step", ct);
            return new ChainStepLine(Field(line, "rule"));
        }
        catch (TimeoutException)
        {
            return null;
        }
    }

    /// <summary>
    /// The <c>version</c> of the one session item whose key begins with <paramref name="sessionRef"/>, read by a
    /// consistent scan, since a prefix cannot name a partition key
    /// (https://docs.aws.amazon.com/cli/latest/reference/dynamodb/scan.html); null when no item, or more than one,
    /// matches. A reference that is not 12 lowercase hex characters is refused before any call.
    /// </summary>
    public async Task<long?> VersionOfAsync(string sessionRef, CancellationToken ct)
    {
        if (sessionRef is not { Length: 12 } || !sessionRef.All(char.IsAsciiHexDigitLower))
        {
            throw new ArgumentException("a session_ref is 12 lowercase hex characters (contracts/telemetry.md).", nameof(sessionRef));
        }

        string values = new JsonObject { [":ref"] = new JsonObject { ["S"] = sessionRef } }.ToJsonString();
        string names = new JsonObject { ["#v"] = "version" }.ToJsonString();
        string output = await runner.RunAsync("aws",
            ["dynamodb", "scan", "--table-name", table, "--consistent-read", "--filter-expression", "begins_with(pk, :ref)",
             "--expression-attribute-values", values, "--projection-expression", "#v", "--expression-attribute-names", names,
             "--output", "json", "--region", cell.Region], ct);
        using JsonDocument answer = JsonDocument.Parse(output);
        JsonElement[] items = [.. answer.RootElement.GetProperty("Items").EnumerateArray()];
        return items is [JsonElement item] && item.TryGetProperty("version", out JsonElement version) && version.TryGetProperty("N", out JsonElement number)
            ? long.Parse(number.GetString()!, NumberStyles.None, CultureInfo.InvariantCulture)
            : null;
    }

    private static string? Field(JsonElement line, string name) =>
        line.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static int? Status(JsonElement line) =>
        line.TryGetProperty("status", out JsonElement value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int status) ? status : null;

    private static DateTimeOffset? At(JsonElement line) =>
        Field(line, "ts") is { } ts && DateTimeOffset.TryParse(ts, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out DateTimeOffset at) ? at : null;
}
