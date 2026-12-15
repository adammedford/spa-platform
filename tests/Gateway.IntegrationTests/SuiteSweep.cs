using Gateway.IntegrationTests;
using Gateway.TestHarness;

// N-16's claim is about every line the suite produced (#1696, ticket 4), and the suite starts the gateway
// test harness at 84 call sites in 40 files, the two-host shell among them. Its one named N-16 test
// searches its own fragment journey, so a leak anywhere else reaches a failure only here (Q10). An
// assembly fixture is the one place that runs after the last test: xUnit creates it before the first
// test and disposes it after the last, and every harness that started enrolled itself in
// RunSweep.Default, so no test opts in.
//
// A leak fails the run as a cleanup failure, with the verdict's line, which names each leak's kind,
// form and offset and never the value or the line. No named N-16 test is added here (Q10): the
// fixture's proof is a mutation run through tools/check.sh --full, recorded on #1726.
[assembly: AssemblyFixture(typeof(SuiteSweep))]

namespace Gateway.IntegrationTests;

/// <summary>
/// The integration suite's end-of-run never-logged sweep (N-16; #1696). See the comment above the
/// assembly attribute for why it lives here rather than in a test.
/// </summary>
public sealed class SuiteSweep : IDisposable
{
    private bool disposed;

    public void Dispose()
    {
        if (disposed)
        {
            return;
        }

        disposed = true;

        // A run filtered to tests that start no harness enrols none, and the verdict passes saying
        // nothing was searched (#1696 user story 11). The verdict's line goes to the process's standard
        // output whatever it says, so a run's output carries what was searched: the harnesses, lines,
        // values and elapsed time are the cross product's measured cost (Q6), and a filtered run says
        // it searched nothing rather than looking like a clean sweep. The test executable run directly
        // always prints it; `dotnet test` printed it only under a module that failed, and not under a
        // passing one even with `--show-stdout All --output Detailed` (#1726).
        SweepVerdict verdict = RunSweep.Default.Verdict();
        Console.WriteLine(verdict.ToString());
        Assert.True(verdict.Failures.Count == 0, "at the end of the integration run, " + verdict);
    }
}
