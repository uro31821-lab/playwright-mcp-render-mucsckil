# Synthetic browser acceptance

This is a development-only HTTP parent and iframe harness. It serves the actual
`getRevenueWidgetHtml()` result and uses only the synthetic aggregate fixture.
It does not connect to ChatGPT, a real clinic, a phone, an account or production.

The HTTP server binds only to `127.0.0.1` on an ephemeral port. Playwright rejects
every request whose origin differs from that server. Source links use
`https://example.invalid/jh-a2ui/synthetic/...`; the synthetic host records their
official `ui/open-link` or compatibility `window.openai.openExternal` request and
returns a host response without performing navigation.

## GitHub CI command

Use the repository's existing `package-lock.json` and Playwright version:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npx playwright install --with-deps chromium
node jh-server/owner-setup/a2ui/browser-check/run.mjs --output artifacts/jh-a2ui-browser
```

No dependencies, production flags or credentials are added. The optional
`PLAYWRIGHT_BROWSERS_PATH` is the ordinary Playwright browser-cache setting.

The runner produces `receipt.json` and `screenshots/*.png`, exits nonzero on a
failed or blocked case, and records screenshots even when a case fails. Upload
the output directory with an `always()` artifact step so failures remain
reviewable. A screenshot hash proves the saved file identity; visual review is
a separate human/root-agent step.

## Eight checks

1. Initialization-order robustness at 360px: the intentionally early tool-input
   and result follow the initialize response without waiting for initialized.
2. Month selection, exact confirmed values and table/button fit at 390px.
3. Table/button fit at 1280px and safe source handoff through `ui/open-link`.
4. Exact reopen recovery via the explicit `window.openai.widgetState` compatibility
   API, including `window.openai.openExternal` source handoff.
5. Rapid choices with delayed host responses, retaining the final month.
6. Unsupported A2UI catalog fallback with exact numbers, numbered choices and sources.
7. Unsupported host leaves the loading state and refers to the existing chat text.
8. Pure standard MCP Apps reopen starts from the incoming model's selected month
   and explains that restoration is not guaranteed.

The first three cases also review the actual widget in **light and dark at
360, 390 and 1280px**, without adding cases. Browser color-scheme emulation and
the standard `ui/notifications/host-context-changed` theme notification are
changed together. The 390px view retains its selected closed month; the 360px
and 1280px views contain both actual and estimated values.

`receipt.json` includes six `themeReviews` with rendered layout, computed colors,
contrast ratios and keyboard-focus observations. Text, metric/badge labels,
selected/unselected buttons, links, comparison text and table values need at
least **4.5:1** contrast. Actual/estimate bars against their tracks and keyboard
focus outlines against the surrounding canvas need at least **3:1**. The runner
composites computed alpha colors over observed ancestor backgrounds, and refuses
to report a simple ratio for gradients, images or unaccounted element opacity.
Keyboard Tab/Shift+Tab checks cover the selected period button and a source link;
the estimate bar must retain its dashed cue. These checks supplement visual
review and are not a complete accessibility audit.

The existing case screenshot filenames remain the light views. Each of the first
three cases adds a `-dark.png` capture, and `mcp-1280-source-overview.png` shows the
1280×900 light viewport for a compact review. Every capture has its actual theme,
viewport width and file hash in the receipt. A failure during dark review keeps
the dark filename so an earlier light capture is not mislabeled or overwritten.

All other standard cases wait for `ui/notifications/initialized`, then send the
actual synthetic request as `ui/notifications/tool-input` before its matching
`ui/notifications/tool-result`. The first case deliberately violates only that
initialized boundary to check the renderer's defensive behavior.

The host sends only standard `ui/initialize` host-context fields (`theme`,
`locale`). It does not invent a state-recovery field or treat
`ui/update-model-context` as persistent widget state. The compatibility case
emulates documented `window.openai` behavior separately.

Passing these checks proves this synthetic HTTP/browser path only. The JSON
receipt explicitly retains `chatgptAcceptance: not_run` and
`phoneAcceptance: not_run`.
