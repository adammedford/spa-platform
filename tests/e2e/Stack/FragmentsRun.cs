using System.Diagnostics;
using System.Runtime.ExceptionServices;
using Xunit.Sdk;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// What one attempt of a fragments row drove: its context, its requests, and its recording; or, where
/// the driver cannot yet drive a part of the row, <see cref="Missing"/> naming it, which the run reports
/// as not proved without judging.
/// </summary>
public sealed record Driven<T>(FragmentsContext Context, IReadOnlyList<Step> Steps, T Record)
{
    public string? Missing { get; init; }

    /// <summary>
    /// When the drive stopped watching the cell, for a row whose lines come from something other than its
    /// own requests (F-31's rolling deploy): the read keeps lines delivered up to
    /// <see cref="ContinuityBounds.LogDelivery"/> after the later of this and the last request.
    /// </summary>
    public DateTimeOffset? Until { get; init; }
}

/// <summary>
/// One fragments row's run (#1005), in #358's form: the row's bound read back from its earlier evidence,
/// nothing driven once it is spent, each attempt followed by the log-delivery wait and a read of the
/// gateway's lines cut at it, those lines kept beside the row's file (#1938), the control checked on every
/// read and the row stopped at once when it is on no stream, and the evidence written whatever the verdict. The verdict's message passes
/// <see cref="FragmentsEvidence.Unsafe"/> before anything prints it. A row whose driver stops is reported
/// as the continuity runner reports one (#1194, ported by #1719): not proved, with the stop's reason.
/// </summary>
public sealed class FragmentsRun(FragmentsEvidence evidence, ContinuityLog log)
{
    /// <summary>How long the run waits before each read; the read always runs to <see cref="ContinuityBounds.LogDelivery"/> after the last request.</summary>
    public TimeSpan Delivery { get; init; } = ContinuityBounds.LogDelivery;

    private static readonly TimeSpan ClockMargin = TimeSpan.FromSeconds(5);

    /// <summary>
    /// The row. <paramref name="fill"/> is given by a row whose record is read in part from the lines: it answers
    /// the record filled in, once the control is placed and before the attempt is recorded, so the judge and the
    /// row's file hold one record (#1938). When it throws, the file holds the record as driven and the row stops
    /// as it does for a stopped driver.
    /// </summary>
    public async Task<RowResult> RowAsync<T>(
        string row,
        Step control,
        Func<int, CancellationToken, Task<Driven<T>>> attempt,
        Func<Driven<T>, GatewayCapture, RowResult> judge,
        CancellationToken ct,
        Func<Driven<T>, GatewayCapture, T>? fill = null)
    {
        FragmentsRowEvidence? earlier = await evidence.EarlierAsync(row, ct);
        RowBound budget = FragmentsEvidence.Left(row, earlier);
        RowBound bound = FragmentsBounds.Of(row);
        if (budget.Spent)
        {
            RowResult spent = RowResult.NotProved(
                $"the row's bounds are spent ({bound.Attempts} attempts, {bound.Wall.TotalMinutes} minutes, reruns included); a fresh budget needs a fresh {FragmentsEvidence.Variable} directory", []);
            await evidence.WriteAsync(row, spent, [], 0, TimeSpan.Zero, ct);
            return spent;
        }

        Stopwatch wall = Stopwatch.StartNew();
        List<FragmentsAttempt> attempts = [];
        RowResult result = RowResult.NotProved("no attempt was made", []);
        try
        {
            while (attempts.Count < budget.Attempts && wall.Elapsed < budget.Wall)
            {
                Driven<T> driven = await attempt(attempts.Count + 1, ct);

                // Counted on from the earlier runs' attempts, so no run writes over another's lines.
                int number = (earlier?.Attempts ?? 0) + attempts.Count + 1;
                if (driven.Missing is { } missing)
                {
                    attempts.Add(Recorded(number, driven, control, null));
                    result = RowResult.NotProved($"the driver cannot yet {missing}", []);
                    break;
                }

                GatewayCapture capture = await WaitAndReadAsync(control, driven.Steps, driven.Until, ct);
                RowResult? uncontrolled = ContinuityObserver.Control(control, capture);
                Exception? unfilled = null;
                if (uncontrolled is null && fill is not null)
                {
                    try
                    {
                        driven = driven with { Record = fill(driven, capture) };
                    }
                    catch (Exception failed)
                    {
                        unfilled = failed;
                    }
                }

                attempts.Add(Recorded(number, driven, control, capture));
                await KeepLinesAsync(row, number, capture, unfilled);
                if (uncontrolled is not null)
                {
                    result = uncontrolled;
                    break;
                }

                result = Printable(judge(driven, capture));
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

            if (stopped is OperationCanceledException or RowRefusedException or UnsafeEvidenceException)
            {
                await WriteBesideAsync(stopped, () => WriteAsync(row, result, attempts, wall.Elapsed));
                throw;
            }

            FailException failed = Failure(result);
            await WriteBesideAsync(failed, () => WriteAsync(row, result, attempts, wall.Elapsed));
            throw failed;
        }

        await WriteAsync(row, result, attempts, wall.Elapsed);
        return result;
    }

    /// <summary>
    /// The lines the attempt's read gave (<see cref="FragmentsEvidence.WriteLinesAsync"/>), then the failure of the
    /// fill-in step, <paramref name="unfilled"/>, when there was one: both together when the write fails too.
    /// </summary>
    private async Task KeepLinesAsync(string row, int number, GatewayCapture capture, Exception? unfilled)
    {
        Task Write() => evidence.WriteLinesAsync(row, number, capture, CancellationToken.None);
        if (unfilled is null)
        {
            await Write();
            return;
        }

        await WriteBesideAsync(unfilled, Write);
        ExceptionDispatchInfo.Throw(unfilled);
    }

    /// <summary>
    /// The row's file; one whose attempts held a credential's shape is written again with none of them
    /// and the refusal as its reason, so the row still records its spent bounds and says why (N-16).
    /// </summary>
    private async Task WriteAsync(string row, RowResult result, IReadOnlyList<FragmentsAttempt> attempts, TimeSpan wall)
    {
        try
        {
            await evidence.WriteAsync(row, result, attempts, attempts.Count, wall, CancellationToken.None);
        }
        catch (UnsafeEvidenceException unsafeEvidence)
        {
            RowResult refused = RowResult.NotProved($"the row's attempts held {unsafeEvidence.Kind}, so none of them was written", []);
            await evidence.WriteAsync(row, refused, [], attempts.Count, wall, CancellationToken.None);
            throw;
        }
    }

    /// <summary>
    /// A verdict whose message would print a credential's shape keeps its verdict and loses its reason and
    /// observations: a failure message is output too (AGENTS.md).
    /// </summary>
    public static RowResult Printable(RowResult result) =>
        FragmentsEvidence.Unsafe(result.Message) is { } kind
            ? new RowResult(result.Verdict, $"the observations held {kind}, so none is printed", [])
            : result;

    /// <summary>
    /// The attempt with the task ids its steps and the control were found on added to the driver's, the read's
    /// clocks as it met the control (#1708), and where it placed each of them (#1938).
    /// </summary>
    private static FragmentsAttempt Recorded<T>(int number, Driven<T> driven, Step control, GatewayCapture? capture)
    {
        StepPlacement[]? placements = capture is null ? null : [.. driven.Steps.Append(control).Select(step => StepPlacement.Of(step, capture))];
        IEnumerable<string> located = placements?.Select(place => place.TaskId).OfType<string>() ?? [];
        FragmentsContext context = driven.Context with
        {
            TaskIds = [.. driven.Context.TaskIds.Concat(located).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal)],
        };
        return new FragmentsAttempt(number, context, driven.Steps, FragmentsObserver.Recorded(driven.Record), capture?.Clock(control), placements);
    }

    /// <summary>
    /// A stopped row's reason (#1194's form): the failure's kind and its message through <see cref="Redacted.Text"/>,
    /// the continuity runner's redactor, which takes out every absolute URL's query and every JWT. The redacted message
    /// then passes <see cref="FragmentsEvidence.Unsafe"/> alone, which catches what the redactor does not look for
    /// (a data-protection payload, a <c>__Host-</c> cookie outside a URL, a code or state in a relative URL); when it
    /// holds one, the reason keeps the type and names the kind. The check is the message's alone, so the failure and
    /// the file carry the same line and the write-time scan never refuses a file over the stop's own reason.
    /// </summary>
    private static string StoppedWith(Exception stopped)
    {
        string message = Redacted.Text(stopped.Message, []);
        return FragmentsEvidence.Unsafe(message) is { } kind
            ? $"the driver stopped with {stopped.GetType().Name}; its message held {kind}, so it is not printed"
            : $"the driver stopped with {stopped.GetType().Name}: {message}";
    }

    /// <summary>
    /// A stopped row's failure, raised by the verdict's own <see cref="RowResult.Assert"/>, so the test's message is
    /// the verdict line the file holds (<c>not proved: the driver stopped with …</c>) and carries no inner exception,
    /// whose message xUnit would print as it came.
    /// </summary>
    private static FailException Failure(RowResult result)
    {
        try
        {
            result.Assert();
        }
        catch (FailException failed)
        {
            return failed;
        }

        throw new UnreachableException($"a stopped row's verdict is not proved, and this one is {result.Verdict}.");
    }

    /// <summary>
    /// The evidence write after the row has already failed, by #1695's fault table: a write the scan refuses lets the
    /// scan's own exception out alone, its file rewritten bare (<see cref="WriteAsync"/>); a write that fails
    /// otherwise is reported beside the row's own failure, <paramref name="failure"/> first, which is the verdict's
    /// failure, or a refusal or a cancellation as it came, and never the driver's exception as it came.
    /// </summary>
    private static async Task WriteBesideAsync(Exception failure, Func<Task> write)
    {
        try
        {
            await write();
        }
        catch (Exception failed) when (failed is not UnsafeEvidenceException)
        {
            throw new AggregateException(failure, failed);
        }
    }

    private async Task<GatewayCapture> WaitAndReadAsync(Step control, IEnumerable<Step> steps, DateTimeOffset? until, CancellationToken ct)
    {
        await Task.Delay(Delivery, ct);
        DateTimeOffset last = steps.Select(step => step.At).Append(control.At).Append(until ?? control.At).Max();
        return await log.ReadAsync(control.At - ClockMargin, last + ContinuityBounds.LogDelivery, ct);
    }
}
