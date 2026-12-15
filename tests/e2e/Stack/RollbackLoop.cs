using Gateway.TestHarness;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// What the rollback row's drive reads and pulls (#1689): the live registry through
/// <see cref="CellAws"/>, the cell's tasks on ECS, a fresh session's sign-in, one session call, and
/// the pause between turns. <see cref="ContinuityDriver.RollbackAsync"/> gives the cell's own; a test
/// gives a double.
/// </summary>
public interface IRollbackCell
{
    /// <summary>The live registry (<see cref="CellAws.LiveRegistryAsync"/>).</summary>
    Task<LiveRegistry> RegistryAsync(CancellationToken ct);

    /// <summary>The service's tasks whose desired status is RUNNING (<see cref="ContinuityEcs.ListedAsync"/>).</summary>
    Task<IReadOnlyList<EcsTaskState>> ListedAsync(CancellationToken ct);

    /// <summary>The tasks by id (<see cref="ContinuityEcs.DescribeAsync"/>).</summary>
    Task<IReadOnlyList<EcsTaskState>> DescribeAsync(IReadOnlyList<string> ids, CancellationToken ct);

    /// <summary>A fresh profile signed in to app 1, on the build running now.</summary>
    Task<SessionCookies> SignInAsync(CancellationToken ct);

    /// <summary>One raw <c>GET /bff/session</c> with the session's cookies.</summary>
    Task<Step> CallAsync(string name, SessionCookies cookies, CancellationToken ct);

    Task PauseAsync(TimeSpan delay, CancellationToken ct);
}

/// <summary>
/// What the rollback row recorded: the tasks it found running before the rollback, as described once
/// it ended, the replacements, each session's calls during the rollout, and each session's one call
/// after it, which is empty when the rollout did not finish inside the bound.
/// </summary>
public sealed record ContinuityRollback(
    IReadOnlyList<EcsTask> OldTasks,
    IReadOnlyList<EcsTask> NewTasks,
    IReadOnlyList<IReadOnlyList<Step>> Sessions,
    IReadOnlyList<Step> After)
{
    /// <summary>Every call the row sent, for the evidence file and the log read.</summary>
    public IEnumerable<Step> Steps => [.. Sessions.SelectMany(calls => calls), .. After];
}

/// <summary>
/// The rollback row's drive (#1689, #1678's decision; wiz's sitting E, step E0). Before anything is
/// signed in it reads the live registry and refuses, with <see cref="RowRefusedException"/>, unless a
/// pre-fragments build can read it (<see cref="LiveRegistry.UnreadableBeforeFragments"/>), and refuses
/// unless exactly two gateway tasks run, the two-task cell with the durable store the row is about.
/// Then it signs in <see cref="Sessions"/> sessions on the build running now, writes one line starting
/// <see cref="LaunchLine"/> for the operator to run <c>rollback.sh</c>, and calls each session once a
/// turn until every old task has a <c>stoppedAt</c> and every replacement runs, when each session
/// calls once more: the call that must answer 200 on the older build.
/// </summary>
public sealed class RollbackLoop(IRollbackCell cell, TimeProvider time, TextWriter output)
{
    /// <summary>How many sessions are signed in before the rollback.</summary>
    public const int Sessions = 2;

    /// <summary>How long the loop waits between turns.</summary>
    public static readonly TimeSpan Turn = TimeSpan.FromSeconds(5);

    /// <summary>The start of the one line the drive writes, standard output on the cell, once its sessions are signed in: E0's rollback signal.</summary>
    public const string LaunchLine = "row10: run rollback.sh now";

    public async Task<ContinuityRollback> RunAsync(TimeSpan bound, CancellationToken ct)
    {
        if ((await cell.RegistryAsync(ct)).UnreadableBeforeFragments() is { } unreadable)
        {
            throw new RowRefusedException($"row 10 rolls nothing back: {unreadable}.");
        }

        EcsTaskState[] old = [.. (await cell.ListedAsync(ct)).Where(task => task.LastStatus == "RUNNING")];
        if (old.Length != 2)
        {
            throw new RowRefusedException(
                $"row 10 rolls nothing back: it needs the two-task cell, exactly two RUNNING tasks of the gateway's service, and {old.Length} RUNNING ({string.Join(", ", old.Select(task => task.Id))}).");
        }

        HashSet<string> oldIds = [.. old.Select(task => task.Id)];
        List<SessionCookies> cookies = [];
        for (int s = 0; s < Sessions; s++)
        {
            cookies.Add(await cell.SignInAsync(ct));
        }

        await output.WriteLineAsync(
            $"{LaunchLine} ({time.GetUtcNow():O}): {Sessions} sessions are signed in on the running build ({string.Join(", ", old.Select(task => $"{task.Id} {task.Digest ?? "no digest"}"))})");
        await output.FlushAsync(ct);

        List<Step>[] calls = [.. Enumerable.Range(0, Sessions).Select(_ => new List<Step>())];
        long started = time.GetTimestamp();
        bool ended = false;
        while (!ended && time.GetElapsedTime(started) < bound)
        {
            for (int s = 0; s < Sessions; s++)
            {
                calls[s].Add(await cell.CallAsync($"session-{s + 1}-call-{calls[s].Count + 1}", cookies[s], ct));
            }

            EcsTaskState[] fresh = [.. (await cell.ListedAsync(ct)).Where(task => !oldIds.Contains(task.Id))];
            IReadOnlyList<EcsTaskState> before = await cell.DescribeAsync([.. oldIds], ct);
            ended = before.All(task => task.StoppedAt is not null) && fresh.Length > 0 && fresh.All(task => task.LastStatus == "RUNNING");
            if (!ended)
            {
                await cell.PauseAsync(Turn, ct);
            }
        }

        List<Step> after = [];
        if (ended)
        {
            for (int s = 0; s < Sessions; s++)
            {
                after.Add(await cell.CallAsync($"session-{s + 1}-after", cookies[s], ct));
            }
        }

        IReadOnlyList<EcsTaskState> stopped = await cell.DescribeAsync([.. oldIds], ct);
        IReadOnlyList<EcsTaskState> replacements = [.. (await cell.ListedAsync(ct)).Where(task => !oldIds.Contains(task.Id))];
        return new ContinuityRollback([.. stopped.Select(task => task.Task)], [.. replacements.Select(task => task.Task)], calls, after);
    }
}

/// <summary>
/// The rollback row's judge (#1689), a recording in and a verdict out, as <see cref="ContinuityObserver"/>'s
/// rules are. Failed: a call answered 401 or a 5xx, a gateway task logged the session store's
/// SessionFormatUnknown line, or a session's call after the rollback answered other than 200. Not
/// proved: the rollout did not finish inside the bound, the two builds' digests are not both known and
/// different, or a call after the rollback was not placed on a replacement task. Its observations
/// name both builds' tasks with their digests, as F-22's do.
/// </summary>
public static class RollbackObserver
{
    /// <summary>
    /// The literal head of the session store's SessionFormatUnknown warning
    /// (src/Platform.Identity/DynamoDbSessionStore.cs, <c>Live</c>). The JSON formatter writes no event
    /// name, so the line is known by its <c>msg</c>; RollbackLoopTests reads the source and fails when
    /// the message no longer starts with this.
    /// </summary>
    public const string SessionFormatUnknownPrefix = "A session item carries format";

    public static RowResult Judge(ContinuityRollback rollback, GatewayCapture capture)
    {
        List<string> observed = [$"old tasks {Describe(rollback.OldTasks)}; new tasks {Describe(rollback.NewTasks)}"];
        int unauthenticated = Contract.Error("unauthenticated").Status;
        foreach (Step call in rollback.Steps)
        {
            if (call.ConnectionError is not null)
            {
                observed.Add($"{call.Name}: a connection error, missing coverage");
            }
            else if (call.Status is { } status && (status >= 500 || status == unauthenticated))
            {
                return RowResult.Failed($"{call.Name} answered {status}", observed);
            }
        }

        if (capture.Events.FirstOrDefault(line => line.Field("msg")?.StartsWith(SessionFormatUnknownPrefix, StringComparison.Ordinal) == true) is { } unknown)
        {
            return RowResult.Failed($"task {unknown.TaskId} logged the session store's SessionFormatUnknown line", observed);
        }

        if (rollback.After.Count == 0)
        {
            return RowResult.NotProved("the rollback did not finish inside the bound: an old task had no stoppedAt or no replacement ran", observed);
        }

        string?[] oldDigests = [.. rollback.OldTasks.Select(task => task.Digest)];
        string?[] newDigests = [.. rollback.NewTasks.Select(task => task.Digest)];
        if (oldDigests.Concat(newDigests).Any(digest => digest is null) || oldDigests.Intersect(newDigests, StringComparer.Ordinal).Any())
        {
            return RowResult.NotProved("the two builds' image digests are not both known and different, so this was no rollback to an older build", observed);
        }

        foreach (Step after in rollback.After)
        {
            if (after.ConnectionError is null && after.Status != 200)
            {
                return RowResult.Failed($"{after.Name} answered {after.Status?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "nothing"} on the older build, not 200", observed);
            }

            Placement placed = capture.Locate(after);
            observed.Add($"{after.Name}: {placed}");
            if (!rollback.NewTasks.Any(task => task.Id == placed.TaskId))
            {
                return RowResult.NotProved($"{after.Name} was not placed on a replacement task", observed);
            }
        }

        return RowResult.Passed("every session answered 200 on the older build after the rollback, no call got a 401 or a 5xx, and no task logged SessionFormatUnknown", observed);
    }

    private static string Describe(IReadOnlyList<EcsTask> tasks) =>
        tasks.Count == 0 ? "none" : string.Join(", ", tasks.Select(task => $"{task.Id} ({task.Digest ?? "no digest"})"));
}
