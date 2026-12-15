namespace Platform.Registry;

/// <summary>
/// How <see cref="RegistrySource"/> tells a secret source that a poll has ended (#1759, decided on
/// #1583 Q1 to Q5 and #1605). Internal to this project, so <c>IClientSecretSource</c> and the test
/// double that implements it do not change; a source that does not implement it keeps every value.
/// </summary>
internal interface ISecretRetirement
{
    /// <summary>
    /// Called at the end of every poll, a <c>304</c> included, with no background timer.
    /// </summary>
    /// <param name="active">
    /// Every reference the live snapshot names, those of the apps a cold start left out while any are,
    /// and the unapplied candidate's when the poll ended <see cref="RefreshOutcome.SecretsUnreadable"/>.
    /// A held reference outside it starts its retirement grace.
    /// </param>
    /// <param name="failuresKept">The references of the apps a cold start left out; every other failure is forgotten.</param>
    void PollEnded(IReadOnlySet<string> active, IReadOnlySet<string> failuresKept);
}
