using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// O2's overlap and its rounds (<see cref="BrowserOverlap"/>, <see cref="FallbackRounds"/>, #1936) in Chromium on the
/// local stack: that the drive works in a browser. The local cell is one process over a store in memory, so how
/// often its writes conflict says nothing of DynamoDB on two tasks, and no conflict count is asserted.
/// </summary>
public sealed class FallbackRoundsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Every_fallback_of_every_round_returns_to_the_shell_with_a_fragment_write_in_the_gateways_log()
    {
        // Mutation: navigating to /bff/login without the fragment in BrowserOverlap.NavigateAsync writes no fragment set in
        // a fallback and fails the write's assertion; to a returnUrl other than / it never ends on the shell. Counting
        // every /signin-oidc request in BrowserOverlap.SignInOverlappedAsync, the shell's own callback among them, or the
        // /bff/chain steps, fails the chain's count.
        string[] fragments = [.. GatewayHarnessOptions.ShellFragmentIds.Take(5)];
        await using LocalStack stack = await LocalStack.StartAsync(GatewayHarnessOptions.Shell(fragments.Length));

        (IReadOnlyList<Step> overlap, IOverlappedSession session) =
            await BrowserOverlap.StartAsync(stack, stack.App("shell"), FragmentsWorkloads.OverlapName, fragments[^1], Ct);
        await using IOverlappedSession open = session;
        IReadOnlyList<Step> rounds = await FallbackRounds.RunAsync(session, FragmentsWorkloads.OverlapName, fragments, FragmentsWorkloads.OverlapRounds, Ct);

        Assert.Equal(2, overlap.Count);
        Assert.Equal(FragmentsWorkloads.OverlapRounds * fragments.Length, rounds.Count);
        GatewayEvent[] lines = [.. stack.LogLines(FragmentsLines.FragmentWritePrefix).Select(line => new GatewayEvent("local", "local", default, default, line))];
        (string Trace, string Fragment, (string Writer, string Outcome, int Attempts) Write)[] writes = [.. lines
            .Where(line => FragmentsLines.FragmentWrite(line) is not null)
            .Select(line => (line.Field("trace_id")!, FragmentOf(line), FragmentsLines.FragmentWrite(line)!.Value))];
        Assert.All(rounds, step =>
        {
            Exchange[] sent = [.. stack.LoadBalancer.Exchanges.Where(exchange => exchange.Sent(ClientTrace.Header)?.Contains(step.TraceId, StringComparison.Ordinal) == true)];
            Assert.Contains(sent, exchange => exchange.Url.AbsolutePath == "/" && exchange.Status is 200 or 304);
            (_, string fragment, (string writer, _, _)) = Assert.Single(writes, write => write.Trace == step.TraceId);
            Assert.Equal("fallback", writer);
            Assert.EndsWith("-" + fragment, step.Name, StringComparison.Ordinal);
        });

        // The chain skips the overlapped fragment when its fallback was written first, so either count is right.
        int chain = writes.Count(write => write.Write.Writer == FragmentsLines.Chain);
        Assert.InRange(chain, fragments.Length - 1, fragments.Length);
        Assert.Equal(chain, session.ChainCallbacks);

        int[] attempts = [.. writes.Where(write => rounds.Any(step => step.TraceId == write.Trace)).Select(write => write.Write.Attempts)];
        TestContext.Current.TestOutputHelper!.WriteLine(
            $"{session.ChainCallbacks} chain callbacks and {chain} chain writes; {FragmentsWorkloads.OverlapRounds} rounds, {attempts.Length} writes, {attempts.Count(each => each > 1)} of more than one attempt, max {attempts.Max()}: one process over a store in memory, no figure for DynamoDB on two tasks");
    }

    /// <summary>The fragment a write's line names, between <c>fragment </c> and the next comma.</summary>
    private static string FragmentOf(GatewayEvent line) => line.Field("msg")!.Split(", fragment ")[1].Split(',')[0];
}
