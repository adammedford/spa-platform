namespace Gateway.IntegrationTests.Continuity;

/// <summary>
/// <see cref="WaitOutput"/> against sample lines of both forms (#1773): the one <c>spactl wait</c> prints
/// today and the one that names each instance's build version (#1602 Q2, option A).
/// </summary>
public sealed class WaitOutputTests
{
    private const string Ready = "Ready: https://app1.example.test/readyz reports revision 2 or later from ";
    private const string Behind = "https://app1.example.test/readyz did not report revision 2 or later from every listed instance within 3 seconds: ";

    // Mutation: requiring the version, or leaving it out of the pattern, turns the rows of the other form red.
    [Theory]
    [InlineData(Ready + "instance host-a at revision 2, instance host-b at revision 2.")]
    [InlineData(Ready + "instance host-a (version 1.4.0+a1b2c3d4e5f6.dirty) at revision 2, instance host-b (version unset) at revision 2.")]
    [InlineData(Ready + "instance host-a at revision 2, instance host-b (version 0.0.0-dev+a1b2c3d4e5f6) at revision 2.")]
    public void A_summary_is_accepted_with_or_without_each_instances_version(string line) =>
        Assert.True(WaitOutput.NamesAt(line, 2, "host-a", "host-b"));

    // Mutations: dropping the digit guard turns the revision-20 row red; matching any id turns the host-c and
    // host-bb rows red; matching any revision turns the revision-1 row red; letting text stand between two
    // instances turns the row with host-c between them red.
    [Theory]
    [InlineData(Ready + "instance host-a at revision 2, instance host-c at revision 2, instance host-b at revision 2.")]
    [InlineData(Ready + "instance host-a at revision 2, instance host-c at revision 2.")]
    [InlineData(Ready + "instance host-a (version new) at revision 2, instance host-bb (version new) at revision 2.")]
    [InlineData(Ready + "instance host-a at revision 2.")]
    [InlineData(Ready + "instance host-a at revision 2, instance host-b at revision 1.")]
    [InlineData(Ready + "instance host-a (version new) at revision 2, instance host-b (version new) at revision 20.")]
    [InlineData(Ready + "instance host-a (version ) at revision 2, instance host-b (version new) at revision 2.")]
    public void A_summary_with_a_wrong_instance_or_revision_is_rejected(string line) =>
        Assert.False(WaitOutput.NamesAt(line, 2, "host-a", "host-b"));

    [Theory]
    [InlineData(Behind + "instance host-b last answered revision 1.")]
    [InlineData(Behind + "instance host-b (version 1.4.0+a1b2c3d4e5f6) last answered revision 1.")]
    [InlineData(Behind + "instance host-a never answered; instance host-b (version old) last answered revision 1; the last answer that named no instance was HTTP 503.")]
    public void A_lagging_instance_is_accepted_with_or_without_its_version(string line) =>
        Assert.True(WaitOutput.NamesLagging(line, "host-b", 1));

    [Theory]
    [InlineData(Behind + "instance host-a last answered revision 1.")]
    [InlineData(Behind + "instance host-a (version old) last answered revision 1.")]
    [InlineData(Behind + "instance host-b last answered revision 2.")]
    [InlineData(Behind + "instance host-b (version old) last answered revision 12.")]
    [InlineData(Behind + "instance host-b never answered.")]
    [InlineData(Behind + "instance host-b (version old) at revision 1.")]
    public void A_lagging_line_with_a_wrong_instance_or_revision_is_rejected(string line) =>
        Assert.False(WaitOutput.NamesLagging(line, "host-b", 1));
}
