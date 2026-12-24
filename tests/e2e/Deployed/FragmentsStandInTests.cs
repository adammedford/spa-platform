using System.Reflection;

namespace Gateway.E2ETests.Deployed;

/// <summary>The table of the fragments rows against the stand-in (<see cref="FragmentsStandIn"/>, #1937) covers the class and shares nothing between rows.</summary>
public sealed class FragmentsStandInTests
{
    private static string[] FactsOf(Type type) =>
        [.. type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly).Where(method => method.GetCustomAttribute<FactAttribute>() is not null).Select(method => method.Name)];

    [Fact]
    public void Every_fragments_row_has_one_entry_a_rehearsal_that_exists_or_a_reason_of_its_own()
    {
        // Mutation: removing any entry of FragmentsStandIn.Rows, or giving O9 the text of O8.
        string[] facts = FactsOf(typeof(FragmentsTests));
        Assert.Equal(12, facts.Length);

        IReadOnlyList<string> faults = FragmentsStandIn.Faults(facts, FactsOf(typeof(FragmentsRehearsalTests)), FragmentsStandIn.Rows);

        Assert.True(faults.Count == 0, string.Join("; ", faults));
    }

    [Fact]
    public void A_table_with_a_hole_a_stranger_a_shared_reason_or_a_rehearsal_nobody_wrote_is_refused()
    {
        // Mutation: dropping any one of the five clauses of FragmentsStandIn.Faults.
        string[] facts = ["A", "B"];
        string[] rehearsals = ["Drives_A"];
        FragmentsRow a = FragmentsRow.Rehearsed("A", "Drives_A");
        FragmentsRow b = FragmentsRow.LeftOut("B", "B's own");
        Assert.Empty(FragmentsStandIn.Faults(facts, rehearsals, [a, b]));

        Assert.Equal(["B has 0 entries"], FragmentsStandIn.Faults(facts, rehearsals, [a]));
        Assert.Equal(["B has 2 entries"], FragmentsStandIn.Faults(facts, rehearsals, [a, b, b with { Reason = "another" }]));
        Assert.Equal(["C is no row Fact"], FragmentsStandIn.Faults(facts, rehearsals, [a, b, FragmentsRow.LeftOut("C", "C's own")]));
        Assert.Equal(["A names Drives_C, which is no rehearsal"], FragmentsStandIn.Faults(facts, rehearsals, [a with { Rehearsal = "Drives_C" }, b]));
        Assert.Equal(["B needs a rehearsal or a reason, and not both"], FragmentsStandIn.Faults(facts, rehearsals, [a, b with { Reason = " " }]));
        Assert.Equal(["B needs a rehearsal or a reason, and not both"], FragmentsStandIn.Faults(facts, ["Drives_A", "Drives_B"], [a, b with { Rehearsal = "Drives_B" }]));
        Assert.Equal(["A and B share \"B's own\""], FragmentsStandIn.Faults(facts, rehearsals, [FragmentsRow.LeftOut("A", "B's own"), b]));
    }
}
