namespace Platform.Registry;

/// <summary>
/// How <see cref="RegistrySource"/> tells a secret source which OAuth client each reference is for, so
/// that one naming a replaced client is read again (#1981). A replaced client's parameter can be
/// deleted and re-created, which starts its versions again, so the same <c>ssm:{name}:{version}</c>
/// can hold another client's secret. What is read again is held beside the live value until the
/// candidate is applied, so a refused candidate leaves the live client its own secret. Internal to this
/// project for <see cref="ISecretRetirement"/>'s reason; a source that does not implement it is
/// preloaded by reference alone.
/// </summary>
internal interface ICandidateSecrets
{
    /// <summary>
    /// <see cref="Platform.Abstractions.IClientSecretSource.PreloadAsync"/> for a candidate: reads each
    /// reference not already read for every client given for it.
    /// </summary>
    Task PreloadAsync(IReadOnlyDictionary<string, HashSet<SecretClient>> clientsByRef, CancellationToken ct);

    /// <summary>
    /// Throws, as <see cref="Platform.Abstractions.IClientSecretSource.Get"/> does, when the candidate
    /// cannot use the reference, though the live snapshot still can.
    /// </summary>
    void EnsureReadable(string secretRef);

    /// <summary>
    /// Puts the candidate's values in use. Called just before the swap: the swap evicts the options
    /// that hold the old value, and the next ones built must find the new. A request still on the
    /// outgoing snapshot then reads the new client's value too, because <c>Get</c> takes only the
    /// reference: the retirement grace covers a reference that left the registry, not a replaced client (#1981).
    /// </summary>
    void Apply();

    /// <summary>Forgets the values of a candidate that is no longer waiting to be applied.</summary>
    void Discard();
}

/// <summary>An OAuth client as a secret belongs to one: a client id is an issuer's own.</summary>
internal readonly record struct SecretClient(string Issuer, string ClientId);
