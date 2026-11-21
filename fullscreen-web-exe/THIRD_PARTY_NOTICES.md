# Third-party notices

## Microsoft Edge WebView2 SDK

The build uses the Microsoft Edge WebView2 SDK from NuGet package
`Microsoft.Web.WebView2` (version 1.0.4314.35). The SDK is provided by
Microsoft under its own license. See:

- `third_party/webview2/LICENSE.txt`
- `third_party/webview2/NOTICE.txt`

The compiled application statically links `WebView2LoaderStatic.lib`.
At runtime it uses the Microsoft Edge WebView2 Runtime installed on the
user's machine, or an optional fixed-version runtime placed in a
`WebView2Runtime` folder next to the executable.
