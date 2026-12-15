using Gateway.SecurityTests.Negative;
using Gateway.TestHarness;

// N-16's claim is about every line the suite produced, so the last word on it has to be spoken after
// the last test class has finished. An assembly fixture is the only place that exists: xUnit creates
// it before the first test and disposes it after the last, so the verdict below reads the whole run's
// log, including the lines of classes that never look at one.
//
// The named tests in CanaryTests cover the kinds searched for; this covers the scope. If the verdict
// finds a value, the run fails as a cleanup error whose message names each leak by kind and offset,
// never by value.
[assembly: AssemblyFixture(typeof(SuiteSweep))]

namespace Gateway.SecurityTests.Negative;

/// <summary>
/// The suite's end of N-16's run-wide sweep (#1696). It plants the suite's canaries in
/// <see cref="RunSweep.Default"/> before the first test, and asserts that sweep's verdict after the
/// last. Every harness enrols itself when its start succeeds, so the verdict covers them all; the
/// search, its list and its guards are the harness's. See the comment above the assembly attribute
/// for why this lives here rather than in a test.
/// </summary>
public sealed class SuiteSweep : IDisposable
{
    private bool disposed;

    /// <summary>Plants the suite's five canaries, each under its own kind, before the first test runs.</summary>
    public SuiteSweep() => RunSweep.Default.Plant([.. Canaries.Planted]);

    public void Dispose()
    {
        if (disposed)
        {
            return;
        }

        disposed = true;

        // A run filtered down to tests that start no harness enrols none, and the verdict passes
        // saying nothing was searched: noted, so it is not mistaken for a clean sweep (#1696, the
        // verdict's fault table).
        SweepVerdict verdict = RunSweep.Default.Verdict();
        if (verdict.Harnesses == 0)
        {
            TestContext.Current.SendDiagnosticMessage(verdict.ToString());
        }

        Assert.True(verdict.Failures.Count == 0, $"N-16 at the end of the run: {verdict}");
    }
}
