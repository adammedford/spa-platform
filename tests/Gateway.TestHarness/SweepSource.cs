namespace Gateway.TestHarness;

/// <summary>
/// What the never-logged search reads of one enrolled harness: its lines and its values (#1696,
/// "The run-wide sweep is an instance with one process-wide default"). Two adapters:
/// <see cref="HarnessSource"/>, which every harness has, and <see cref="PlantedSource"/>, which only
/// the harness's own tests use, to hold the search and its guards to failing.
/// </summary>
internal interface ISweepSource
{
    /// <summary>The source named by its apps, for a failure that must name it without a value.</summary>
    string Name { get; }

    /// <summary>Every line as the console formatter rendered it.</summary>
    IReadOnlyList<string> Rendered { get; }

    /// <summary>Every record's text, exception included. Throws where the text is not kept.</summary>
    IReadOnlyList<string> Text { get; }

    /// <summary>Every value recorded, before the floor.</summary>
    IReadOnlyList<Canary> Values { get; }
}

/// <summary>Lines and values a test chose. Only the harness's own tests build one.</summary>
internal sealed class PlantedSource(string apps, IReadOnlyList<string> rendered, IReadOnlyList<string> text, IReadOnlyList<Canary> values)
    : ISweepSource
{
    public string Name { get; } = "the harness of " + apps;

    public IReadOnlyList<string> Rendered => rendered;

    public IReadOnlyList<string> Text => text;

    public IReadOnlyList<Canary> Values => values;
}

/// <summary>
/// One harness's lines and values: live while the harness runs, and a snapshot of its rendered lines
/// and its values once it is disposed (#1696 Q8), so the run-wide sweep keeps the snapshot and not the
/// harness. The record's text is not kept, since nothing reads a snapshot's and it would hold
/// exception objects for the whole run; the provider is never read after disposal.
/// </summary>
internal sealed class HarnessSource : ISweepSource
{
    private readonly Lock gate = new();
    private readonly List<Canary> recorded = [];
    private GatewayHarness? harness;
    private (IReadOnlyList<string> Rendered, IReadOnlyList<Canary> Values)? snapshot;

    public HarnessSource(GatewayHarness harness, IEnumerable<string> apps)
    {
        this.harness = harness;
        Name = "the harness of " + string.Join(", ", apps);
    }

    public string Name { get; }

    /// <summary>
    /// Records one value the harness minted, with the kind its caller passes. Kept as recorded, so a
    /// rotated-out secret stays on the list after its rotation (#1696 user story 3).
    /// </summary>
    public void Record(string kind, string value)
    {
        lock (gate)
        {
            Add(kind, value);
        }
    }

    /// <summary>
    /// Records a value the gateway read, stored or sent, under <paramref name="kind"/>, once per kind: a
    /// recorder sees the same token at every ticket write and the same cookie on many responses (#1696
    /// ticket 1b). A value already recorded under another kind is recorded under this one too, so an ID
    /// token hint is on the list beside the ID token the session store recorded.
    /// </summary>
    public void RecordOnce(string kind, string value)
    {
        lock (gate)
        {
            if (!pairs.Contains((kind, value)))
            {
                Add(kind, value);
            }
        }
    }

    /// <summary>
    /// Records a value under <paramref name="kind"/> only when it is not on the list under any kind: a
    /// secret the harness minted keeps the kind its secret step gave it when the gateway reads it back
    /// (#1696 Q1).
    /// </summary>
    public void RecordUnlessKnown(string kind, string value)
    {
        lock (gate)
        {
            if (!known.Contains(value))
            {
                Add(kind, value);
            }
        }
    }

    // Under the gate.
    private void Add(string kind, string value)
    {
        recorded.Add(new Canary(kind, value));
        pairs.Add((kind, value));
        known.Add(value);
    }

    private readonly HashSet<(string Kind, string Value)> pairs = [];
    private readonly HashSet<string> known = new(StringComparer.Ordinal);

    public IReadOnlyList<string> Rendered => Read(live => live.Log.Rendered, frozen => frozen.Rendered);

    public IReadOnlyList<string> Text => Read<IReadOnlyList<string>>(
        live => [.. live.Log.Lines.Select(line => line.Text)],
        _ => throw new InvalidOperationException(
            $"{Name} is disposed, and a harness's record text is not kept after disposal (#1696 Q8): "
            + "search it with LogReading.RenderedAndText before disposing it."));

    public IReadOnlyList<Canary> Values => Read(LiveValues, frozen => frozen.Values);

    /// <summary>Takes the snapshot and drops the harness. Called once its hosts have stopped logging; idempotent.</summary>
    public void Freeze()
    {
        lock (gate)
        {
            if (harness is not { } live)
            {
                return;
            }

            snapshot = (live.Log.Rendered, LiveValues(live));
            harness = null;
        }
    }

    private T Read<T>(Func<GatewayHarness, T> live, Func<(IReadOnlyList<string> Rendered, IReadOnlyList<Canary> Values), T> frozen)
    {
        GatewayHarness? running;
        (IReadOnlyList<string>, IReadOnlyList<Canary>)? taken;
        lock (gate)
        {
            running = harness;
            taken = snapshot;
        }

        return running is not null ? live(running) : frozen(taken!.Value);
    }

    /// <summary>
    /// The values recorded, and the tokens the provider issued, read from its own record as the
    /// security suite's sweep reads them (#1696, "Issued tokens"), rotated ones included.
    /// </summary>
    private List<Canary> LiveValues(GatewayHarness live)
    {
        List<Canary> values;
        lock (gate)
        {
            values = [.. recorded];
        }

        values.AddRange(live.Idp.IssuedAccessTokens.Select(token => new Canary(CanaryKinds.AccessToken, token)));
        values.AddRange(live.Idp.IssuedRefreshTokens.Select(token => new Canary(CanaryKinds.RefreshToken, token)));
        return values;
    }
}
