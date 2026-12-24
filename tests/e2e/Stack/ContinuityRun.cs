using System.Diagnostics;
using System.Globalization;
using System.Net.Sockets;
using System.Text.Json;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// One continuity row's run (#358): the row's bounds read back from its earlier evidence (Q148), the
/// lever pulled only when something is left of them, each attempt followed by the log-delivery wait
/// and a read of CloudWatch cut at that wait (Q144), the control checked on every read (Q143) and its
/// clocks recorded from every read (#1708), and the evidence file written whatever the verdict (Q142).
/// </summary>
public sealed class ContinuityRun(ContinuityEvidence evidence, ContinuityLog log)
{
    /// <summary>How long the run waits before each read; the cut is always <see cref="ContinuityBounds.LogDelivery"/> after the last request.</summary>
    public TimeSpan Delivery { get; init; } = ContinuityBounds.LogDelivery;

    /// <summary>How far before the control the read starts: the workstation's clock and the cell's may differ by this much.</summary>
    private static readonly TimeSpan ClockMargin = TimeSpan.FromSeconds(5);

    /// <summary>A two-task row (3, 4, 5, 7, 9): attempts until one verdict is not "not proved" or the bounds are spent.</summary>
    public async Task<RowResult> TwoTaskRowAsync(
        string row,
        Step control,
        Func<CancellationToken, Task>? lever,
        Func<int, CancellationToken, Task<Attempt>> attempt,
        Func<IReadOnlyList<Attempt>, GatewayCapture, RowResult> judge,
        CancellationToken ct)
    {
        RowBudget budget = await evidence.BudgetAsync(row, ct);
        if (budget.Spent)
        {
            RowResult spent = RowResult.NotProved(
                $"the row's bounds are spent ({ContinuityBounds.MaxAttempts} attempts, {ContinuityBounds.MaxWall.TotalMinutes} minutes, reruns included); a fresh budget needs a fresh {ContinuityEvidence.Variable} directory", []);
            await evidence.WriteAsync(row, spent, [], TimeSpan.Zero, ct);
            return spent;
        }

        Stopwatch wall = Stopwatch.StartNew();
        List<Attempt> attempts = [];
        List<ControlClock> clocks = [];
        RowResult result = RowResult.NotProved("no attempt was made", []);
        try
        {
            if (lever is not null)
            {
                await lever(ct);
            }

            while (attempts.Count < budget.Attempts && wall.Elapsed < budget.Wall)
            {
                attempts.Add(await attempt(attempts.Count + 1, ct));
                GatewayCapture capture = await WaitAndReadAsync(control, attempts.SelectMany(each => each.Steps), ct);
                clocks.Add(capture.Clock(control));
                if (ContinuityObserver.Control(control, capture) is { } uncontrolled)
                {
                    result = uncontrolled;
                    break;
                }

                result = judge(attempts, capture);
                if (result.Verdict != Verdict.NotProved)
                {
                    break;
                }
            }
        }
        catch (Exception stopped)
        {
            if (stopped is not OperationCanceledException)
            {
                result = RowResult.NotProved(StoppedWith(stopped), result.Observations);
            }

            await WriteBesideAsync(stopped, () => evidence.WriteAsync(row, result, attempts, wall.Elapsed, CancellationToken.None, ShownBy(stopped), clocks));
            FailUnlessPassedOn(stopped, result);
            throw;
        }

        await evidence.WriteAsync(row, result, attempts, wall.Elapsed, CancellationToken.None, clocks: clocks);
        return result;
    }

    /// <summary>Rows 6 and 8: one drive, one wait, one read, one verdict, written as one attempt.</summary>
    public async Task<RowResult> OnceAsync<T>(
        string row,
        Step control,
        Func<CancellationToken, Task<T>> drive,
        Func<T, IEnumerable<Step>> steps,
        Func<T, GatewayCapture, RowResult> judge,
        CancellationToken ct)
    {
        Stopwatch wall = Stopwatch.StartNew();
        RowResult result = RowResult.NotProved("the row did not finish", []);
        Attempt? recorded = null;
        ControlClock? clock = null;
        try
        {
            T driven = await drive(ct);
            recorded = new Attempt(1, [.. steps(driven)]);
            GatewayCapture capture = await WaitAndReadAsync(control, recorded.Steps, ct);
            clock = capture.Clock(control);
            result = ContinuityObserver.Control(control, capture) ?? judge(driven, capture);
        }
        catch (Exception stopped)
        {
            if (stopped is not OperationCanceledException)
            {
                result = RowResult.NotProved(StoppedWith(stopped), []);
            }

            await WriteBesideAsync(stopped, () => evidence.WriteAsync(row, result, recorded is null ? [] : [recorded], wall.Elapsed, CancellationToken.None, ShownBy(stopped), clock is null ? [] : [clock]));
            FailUnlessPassedOn(stopped, result);
            throw;
        }

        await evidence.WriteAsync(row, result, recorded is null ? [] : [recorded], wall.Elapsed, CancellationToken.None, clocks: clock is null ? [] : [clock]);
        return result;
    }

    /// <summary>
    /// What the page showed, when the driver stopped at a login hold that timed out (rows 5 and 7, #1003)
    /// or whose handler failed (#1029).
    /// </summary>
    private static PageShown? ShownBy(Exception stopped) => stopped switch
    {
        HoldTimeoutException timedOut => timedOut.Page,
        HoldFailedException failed => failed.Page,
        _ => null,
    };

    /// <summary>
    /// A stopped row's reason: the failure's kind and its message (#1194), the message through
    /// <see cref="Redacted.Text"/> so no URL's query and no JWT reaches the evidence file or the output.
    /// A hold whose handler failed names the kind of what the handler met in its own message (#1029).
    /// </summary>
    private static string StoppedWith(Exception stopped) =>
        $"the driver stopped with {stopped.GetType().Name}: {Redacted.Text(stopped.Message, [])}";

    /// <summary>
    /// After the evidence is written, a row whose driver stopped fails as a judged not-proved row does,
    /// through <see cref="RowResult.Assert"/>, so the test's message is the verdict line the file holds
    /// (<c>not proved: the driver stopped with …</c>, Q138, #1194) and carries no inner exception,
    /// whose message xUnit would print unredacted. A cancellation and a precondition refusal
    /// (<see cref="RowRefusedException"/>) are passed on as they came, the refusal keeping its own line.
    /// </summary>
    private static void FailUnlessPassedOn(Exception stopped, RowResult result)
    {
        if (stopped is not (OperationCanceledException or RowRefusedException))
        {
            result.Assert();
        }
    }

    /// <summary>
    /// The evidence write after the row has already failed: a write that fails too is reported beside the
    /// row's own failure rather than in place of it, the shape #212's clean-up took (f234abc).
    /// </summary>
    private static async Task WriteBesideAsync(Exception failure, Func<Task> write)
    {
        try
        {
            await write();
        }
        catch (Exception failed)
        {
            throw new AggregateException(failure, failed);
        }
    }

    private async Task<GatewayCapture> WaitAndReadAsync(Step control, IEnumerable<Step> steps, CancellationToken ct)
    {
        await Task.Delay(Delivery, ct);
        DateTimeOffset last = steps.Select(step => step.At).Append(control.At).Max();
        return await log.ReadAsync(control.At - ClockMargin, last + ContinuityBounds.LogDelivery, ct);
    }
}

/// <summary>
/// A row's precondition refusal, which spends no attempt and stops nothing: row 4's lever when the
/// gateway's service does not run exactly two tasks (#1382). <see cref="ContinuityRun"/> writes its
/// evidence as not proved and rethrows it as it came, so the test's output keeps the refusal's own line,
/// the one wiz's D4 posts (#1194); any other failure of the driver is reported <c>not proved:</c>.
/// </summary>
public sealed class RowRefusedException(string message) : InvalidOperationException(message);

/// <summary>
/// The raw client's requests as a continuity row sends them (Q137): each with a fresh sampled
/// <c>traceparent</c>, the fetch metadata of <see cref="FetchMetadata"/>, the session's cookies when it
/// has one, and nothing kept of the answer but its status and, for a refusal, the code its body names
/// (<see cref="Step.Refusal"/>). A connection error becomes missing coverage (<see cref="Step.Failed"/>).
/// </summary>
public sealed class TracedClient(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send)
{
    /// <summary>
    /// What a browser's same-origin <c>fetch</c> from the app's page sends, as the fixture shell's calls
    /// do: the request gate refuses <c>/api</c> and <c>/bff</c> without <c>Sec-Fetch-Site: same-origin</c>
    /// (contracts/request-gate.md, <c>gate.fetch-site</c>), and the raw HTTP client carries only the
    /// headers given (<see cref="RawClient"/>). Without them every row call with a session was refused
    /// on the cell (#348, #1001).
    /// </summary>
    public static readonly IReadOnlyList<(string Name, string Value)> FetchMetadata =
        [("Sec-Fetch-Site", "same-origin"), ("Sec-Fetch-Mode", "cors"), ("Sec-Fetch-Dest", "empty")];

    /// <summary>The largest refusal body read for its code: a gateway problem or the mock API's refusal is under 100 bytes.</summary>
    private const int MaxRefusalBytes = 4096;

    private const int MaxCodeLength = 64;

    public async Task<Step> SendAsync(string name, HttpMethod method, Uri url, SessionCookies? cookies, int? expect, CancellationToken ct, string? route = null)
    {
        ClientTrace trace = ClientTrace.Fresh();
        DateTimeOffset at = DateTimeOffset.UtcNow;
        using HttpRequestMessage request = new(method, url);
        request.Headers.TryAddWithoutValidation(ClientTrace.Header, trace.Traceparent);
        foreach ((string header, string value) in FetchMetadata)
        {
            request.Headers.TryAddWithoutValidation(header, value);
        }

        if (cookies is not null)
        {
            request.Headers.TryAddWithoutValidation("Cookie", cookies.Reveal());
        }

        try
        {
            using HttpResponseMessage response = await send(request, ct);
            return new Step(name, trace.TraceId, at, (int)response.StatusCode) { Expect = expect, Route = route, Refusal = await RefusalAsync(response, ct) };
        }
        catch (Exception failed) when (failed is HttpRequestException or IOException or SocketException
                                       || (failed is TaskCanceledException && !ct.IsCancellationRequested))
        {
            return Step.Failed(name, trace, at, failed) with { Expect = expect, Route = route };
        }
    }

    /// <summary>
    /// The code of an answer of 400 or above: the top-level <c>code</c> of the gateway's own
    /// <c>application/problem+json</c> (<see cref="Platform.Abstractions.Problems"/>), or the top-level <c>error</c> of the
    /// mock API's <c>application/json</c> (fixtures/MockApi/Routes.cs). Nothing else of the body is kept, and the body of an
    /// answer under 400 is never read: <c>/whoami</c> answers with claims (N-16). The value must be small letters and
    /// <c>_</c> throughout, which every credential's shape breaks. A body that cannot be read or parsed names no code and
    /// leaves the step its status; a cancelled row's read is the row's cancellation.
    /// </summary>
    private static async Task<string?> RefusalAsync(HttpResponseMessage response, CancellationToken ct)
    {
        if ((int)response.StatusCode < 400)
        {
            return null;
        }

        try
        {
            string? property = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant() switch
            {
                "application/problem+json" => "code",
                "application/json" => "error",
                _ => null,
            };
            if (property is null)
            {
                return null;
            }

            // Read to one byte past the limit, whatever length the answer declares.
            byte[] body = new byte[MaxRefusalBytes + 1];
            await using Stream stream = await response.Content.ReadAsStreamAsync(ct);
            int read = await stream.ReadAtLeastAsync(body, body.Length, throwOnEndOfStream: false, ct);
            if (read > MaxRefusalBytes)
            {
                return null;
            }

            using JsonDocument document = JsonDocument.Parse(body.AsMemory(0, read));
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty(property, out JsonElement value)
                && value.ValueKind == JsonValueKind.String
                && value.GetString() is { Length: > 0 and <= MaxCodeLength } code
                && code.All(letter => letter is (>= 'a' and <= 'z') or '_')
                    ? code
                    : null;
        }
        catch (Exception failed) when (failed is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            return null;
        }
    }
}

/// <summary>
/// A session's cookies as a <c>Cookie</c> header value. Like <see cref="Password"/> it prints, formats
/// and serializes as nothing, so no output or evidence file can carry a cookie value (N-16).
/// </summary>
public sealed class SessionCookies
{
    private readonly string value;

    public SessionCookies(string value) => this.value = value;

    /// <summary>The header value, for the one call that puts it on a request.</summary>
    public string Reveal() => value;

    public override string ToString() => "[cookies]";
}

/// <summary>A gateway task as one <c>describe-tasks</c> read gives it; <see cref="Revision"/> is its task definition as family:revision.</summary>
public sealed record EcsTaskState(string Id, string LastStatus, string DesiredStatus, DateTimeOffset? StartedAt, DateTimeOffset? StoppedAt, string? Digest, string? Revision)
{
    public EcsTask Task => new(Id, StartedAt, StoppedAt, Digest);
}

/// <summary>
/// What the continuity rows read and pull on ECS, through the AWS CLI: the gateway service's tasks
/// with their states, timestamps and image digests (row 6, Q146), and row 4's <c>stop-task</c>
/// (Q140, Q145 as #1382 changes it), which drains (#348 Q21). <see cref="CellAws.RunningTasksAsync"/> reads the service's
/// tasks through it (#873), so the two share one list and one describe.
/// </summary>
public sealed class ContinuityEcs(Cell cell, ICommandRunner runner)
{
    /// <summary>The gateway's container in the task definition (infra/modules/cell/ecs.tf, <c>gateway_container_name</c>).</summary>
    public const string GatewayContainer = "gateway";

    /// <summary>The service's tasks whose desired status is RUNNING, pending ones included (https://docs.aws.amazon.com/cli/latest/reference/ecs/list-tasks.html).</summary>
    public async Task<IReadOnlyList<EcsTaskState>> ListedAsync(CancellationToken ct)
    {
        string listed = await runner.RunAsync("aws",
            ["ecs", "list-tasks", "--cluster", cell.Cluster, "--service-name", cell.Service, "--desired-status", "RUNNING", "--output", "json", "--region", cell.Region], ct);
        using JsonDocument list = JsonDocument.Parse(listed);
        string[] ids = [.. list.RootElement.GetProperty("taskArns").EnumerateArray().Select(arn => AfterLast(arn.GetString()!))];
        return ids.Length == 0 ? [] : await DescribeAsync(ids, ct);
    }

    /// <summary>
    /// The tasks by id, as <c>describe-tasks</c> gives them; the CLI v2 prints timestamps in ISO 8601.
    /// An id the answer holds no task for, which ECS reports under <c>failures</c>
    /// (https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTasks.html), refuses the read,
    /// so no caller judges, waits on or counts fewer tasks than it asked about (#1142). A stopped task
    /// stays describable for at least an hour, by that page, longer than row 6's 40-minute bound and
    /// the five minutes of session calls that can follow it.
    /// </summary>
    public async Task<IReadOnlyList<EcsTaskState>> DescribeAsync(IReadOnlyList<string> ids, CancellationToken ct)
    {
        string described = await runner.RunAsync("aws",
            ["ecs", "describe-tasks", "--cluster", cell.Cluster, "--tasks", .. ids, "--output", "json", "--region", cell.Region], ct);
        using JsonDocument tasks = JsonDocument.Parse(described);
        EcsTaskState[] answered = [.. tasks.RootElement.GetProperty("tasks").EnumerateArray().Select(task => new EcsTaskState(
            AfterLast(task.GetProperty("taskArn").GetString()!),
            task.GetProperty("lastStatus").GetString() ?? "",
            task.GetProperty("desiredStatus").GetString() ?? "",
            Time(task, "startedAt"),
            Time(task, "stoppedAt"),
            task.TryGetProperty("containers", out JsonElement containers)
                ? containers.EnumerateArray().Where(c => c.GetProperty("name").GetString() == GatewayContainer)
                    .Select(c => c.TryGetProperty("imageDigest", out JsonElement digest) ? digest.GetString() : null).FirstOrDefault()
                : null,
            task.TryGetProperty("taskDefinitionArn", out JsonElement definition) ? AfterLast(definition.GetString()!) : null))];
        string[] unanswered = [.. ids.Except(answered.Select(task => task.Id), StringComparer.Ordinal)];
        return unanswered.Length == 0
            ? answered
            : throw new InvalidOperationException(
                $"describe-tasks answered for {answered.Length} of the {ids.Count} tasks asked about, so this read refuses rather than answer for fewer: {string.Join(", ", unanswered.Select(id => $"{id}: {FailureReason(tasks.RootElement, id)}"))}.");
    }

    /// <summary>What <c>failures</c> says of a task, by id alone: its entry's ARN names the account.</summary>
    private static string FailureReason(JsonElement answer, string id) =>
        (answer.TryGetProperty("failures", out JsonElement failures)
            ? failures.EnumerateArray()
                .Where(failure => failure.TryGetProperty("arn", out JsonElement arn) && AfterLast(arn.GetString()!) == id)
                .Select(failure => failure.TryGetProperty("reason", out JsonElement reason) ? reason.GetString() : null)
                .FirstOrDefault()
            : null) ?? "no failure reported";

    /// <summary>
    /// Row 4's lever: refuses unless exactly two of the gateway service's tasks are RUNNING, then stops
    /// the first of them by ordinal id and returns both ids. Q145 had the operator name the tunnel's
    /// hop for the lever to spare, but the hop is the bastion's task (#1168), never one of these, so
    /// any of them may stop and the lever takes no id (#1382). The choice is fixed by the ids alone,
    /// so wiz's D4 can say which task will stop from a <c>list-tasks</c> read before it asks.
    /// </summary>
    public async Task<(string Survivor, string Stopped)> StopOneAsync(CancellationToken ct)
    {
        string[] running = [.. (await ListedAsync(ct)).Where(task => task.LastStatus == "RUNNING").Select(task => task.Id).Order(StringComparer.Ordinal)];
        if (running.Length != 2)
        {
            throw new RowRefusedException(
                $"row 4 stops nothing: it needs exactly two RUNNING tasks of the gateway's service, one to stop and one to survive, and {running.Length} {(running.Length == 1 ? "runs" : "run")} ({string.Join(", ", running)}).");
        }

        string stopped = running[0];
        // https://docs.aws.amazon.com/cli/latest/reference/ecs/stop-task.html: SIGTERM, then stopTimeout, as a drain.
        await runner.RunAsync("aws",
            ["ecs", "stop-task", "--cluster", cell.Cluster, "--task", stopped, "--reason", "continuity row 4 (#348)", "--output", "json", "--region", cell.Region], ct);
        return (running[1], stopped);
    }

    private static DateTimeOffset? Time(JsonElement task, string name) =>
        task.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.String
            ? DateTimeOffset.Parse(value.GetString()!, CultureInfo.InvariantCulture)
            : null;

    private static string AfterLast(string arn) => arn[(arn.LastIndexOf('/') + 1)..];
}
