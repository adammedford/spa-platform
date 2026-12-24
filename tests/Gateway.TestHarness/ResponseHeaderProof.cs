namespace Gateway.TestHarness;

/// <summary>
/// The local proof that the gateway's own host sends a response header as large as the ALB accepts
/// (#1946, decided on #1934): the size it sends and the test that sends it. The proof cell cannot measure
/// the host, because every request to it there crosses the ALB, so O9's row cites these two and the test
/// reads them, and the row and the test cannot name different sizes.
/// </summary>
public static class ResponseHeaderProof
{
    /// <summary>
    /// The bytes in the one header value the test sends: the ALB's 32 K quota for an entire response
    /// header, so by that quota no single value it accepts is larger ("HTTP header limits" in
    /// https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-limits.html).
    /// </summary>
    public const int ValueBytes = 32_768;

    /// <summary>
    /// The test's class and method name. Written out because this project cannot reference the test's;
    /// the test holds it to its own name.
    /// </summary>
    public const string Test =
        "ResponseHeaderSizeTests.G9_the_gateway_sends_the_merged_csp_and_a_header_as_large_as_the_alb_accepts";
}
