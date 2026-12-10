# JH A2UI tropical — adapter 0.1.0 / renderer 0.1.1

This is the separate, read-only second development unit of integrated plan
edition 25 §12.8. It presents provided instrument observations and their rule and
execution evidence. It does not place orders, fetch market prices, write records,
dispatch devices, or create execution confirmations. It does not complete the
revenue pilot's outstanding actual-phone acceptance.

## Registration and identity

`JH_A2UI_TROPICAL_PILOT=1` opts in to `jh_a2ui_tropical` and
`ui://jh-a2ui/tropical-v0.1.1-native-1.html`. The flag is off by default and independent
of the revenue pilot. This candidate does not enable it in production.

The earlier `ui://jh-a2ui/tropical-v0.1.0.html` remains an alias serving the same
current HTML under its requested URI. Refresh the connection's metadata for the
new renderer version and URI; an existing iframe cannot be forced to reload.

The handler reuses the existing owner/session authorization binding. It requires
the current authenticated owner and the host-provided conversation identifier;
caller-supplied internal IDs cannot replace either. The model receives only the
trusted binding digest when deriving its task and source identifiers. Raw owner,
conversation and credential values are not returned to the iframe.

The tool has a strict object output schema compatible with MCP SDK 1.25.2.
Errors retain the read-only flags without a successful payload. A separate
`validateReady` requires the full successful model, A2UI surface, binding and
provenance, including agreement between duplicated source data.

## UI delivery

The explanatory response keeps the `🏴‍☠️ 열비서:` text format in tool content.
The native-1 screen concentrates on the nine supplied metrics, signal and
execution evidence tables, series and sources. Canvas and instrument controls
use white, black and gray; alignment blue and current profit-signal red retain
their existing meanings. The price card, duplicate status rows and decorative
intro are removed from new surfaces. Existing catalog entries remain supported
for older surfaces. No rule or financial calculation changes with this layout.

The resource is self-contained `text/html;profile=mcp-app`. The tropical root
`jh-a2ui-tropical-root` is distinct from the revenue root. The packager embeds
the real shared host bridge in its own lexical scope, including its required
local presentation functions; it does not rewrite revenue names into tropical
names. Tropical host identity and selection projection are supplied explicitly
by the renderer's host-bridge options.

Only the two declared local renderer imports are bundled. An unhandled module
import fails resource construction. No external scripts, styles, fonts or
connection domains are permitted. The tool is model-visible only and
`openai/widgetAccessible` remains false. Source links use the host navigation
contract only when the user selects one.

Exact price and quantity strings remain distinct from the finite plotting
numbers used by the graph. Missing data, theoretical quantities, rule signals,
owner-reported execution and broker-verified execution are not interchangeable.
Symbol selection remains within the same task and source revision, with a
text/number alternative when the host cannot display the UI.

## Verification scope

Focused tests use the actual pinned SDK and synthetic data to inspect flag
registration, model-visible schemas, resource contents, authorized calls and
structured error responses. They do not call a brokerage or the production JH
server. Browser rendering and actual ChatGPT/phone acceptance must be recorded
separately; a server-side tool result is not evidence that the screen painted on a
phone.
