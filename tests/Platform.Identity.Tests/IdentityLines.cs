using Platform.Testing;

namespace Platform.Identity.Tests;

/// <summary>
/// Selects a captured identity line by its category and event id name, and reads what it records from its
/// state, never from its wording (#1697, seam 2: the stage hosts configure no console formatter, so the
/// captured event id is what these tests can read). A <c>[LoggerMessage]</c> template's line carries an
/// event id named after its method, since an unset <c>EventName</c> "will equal the method name"
/// (https://learn.microsoft.com/dotnet/api/microsoft.extensions.logging.loggermessageattribute.eventname),
/// and the captured line keeps that id (#540). So rewording a template moves no selection, and renaming its
/// method fails each selection's presence check. The names repeat across classes (#1697 Q8), so a
/// selection always names the category too.
/// </summary>
internal static class IdentityLines
{
    /// <summary>The lines <typeparamref name="TCategory"/> logged, oldest first.</summary>
    public static CapturedLine[] From<TCategory>(this CapturedLog log) =>
        [.. log.Lines.Where(line => line.Category == typeof(TCategory).FullName)];

    /// <summary>
    /// The lines <typeparamref name="TCategory"/> logged through any of the templates named
    /// <paramref name="events"/>, oldest first.
    /// </summary>
    public static CapturedLine[] Named<TCategory>(this CapturedLog log, params string[] events) =>
        log.Named(typeof(TCategory), events);

    /// <summary>
    /// <see cref="Named{TCategory}"/> for a category a type argument cannot name, such as a static class's
    /// (<see cref="FragmentEvents"/>).
    /// </summary>
    public static CapturedLine[] Named(this CapturedLog log, Type category, params string[] events) =>
        [.. log.Lines.Where(line => line.Category == category.FullName && events.Contains(line.EventId.Name, StringComparer.Ordinal))];

    /// <summary>The value the line's template placeholder <paramref name="name"/> carried; the line must carry it once.</summary>
    public static object? Field(this CapturedLine line, string name) => Assert.Single(line.State, pair => pair.Key == name).Value;
}
