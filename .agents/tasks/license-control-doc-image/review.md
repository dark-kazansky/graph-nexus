# Exact license-removal patch and Chrono timeline example

This change adds the requested exact minified-source substitution to the existing license patching workflow and documents the matching Chrono Nexus getting-started result with a locally generated timeline image. The replacement uses one literal `str.replace`, so whitespace or other variants remain untouched. The image is generated from the local timeline implementation because the base documentation had no relevant example image. **Watch for:** No blocking concerns.

**Verdict**: APPROVED

## High-level view

The license patch runs the exact requested substitution before the existing time-gate processing. The recorded in-memory check confirms the target changes while a whitespace variant does not.

The Plain JS getting-started page is the most relevant location because the image depicts the exact two-person, two-call example immediately above it. The committed PNG comes from the local application through a reproducible Playwright script, and its relative link passed the repository link checker.

The commit contains only the requested Python and documentation work. Task files have no later uncommitted edits; unrelated working-tree changes remain separate.

<details>
<summary>Issues (0)</summary>

No actionable findings.

</details>

<details><summary>Details</summary>

## Exact substitution inside the existing patch workflow

`license_control.py` replaces only the literal `f.remove(l(s(),c),l(s(),d),l(s(),u))` with `f.remove("",l(s(),d),l(s(),u))`. The implementation does not use a regex or normalized input. The recorded validation covered the requested match and a non-matching whitespace variant, and syntax compilation passed.

## Locally rendered getting-started result

The figure follows the code and styling that produce the timeline, before interaction handling. Its alt text describes the two people and two calls, while the caption identifies it as the completed result. The generation script imports the local `src/engine/timeline.js`, serves only localhost, and writes a 1350×720 PNG without an external deployment.

The base Chrono documentation contained only shared branding images, not a relevant timeline example, which supports creating a new image. Playwright is already a repository dependency. The recorded documentation check covered 97 pages with zero broken references, including the new `../assets/getting-started/timeline-example.png` path.

## Scope and preservation

The task commit changes `references/license_control.py`, the Plain JS getting-started page, the new image, and its generation script. No task-related file has an uncommitted delta after the commit. Other user changes remain present in the working tree and were not folded into this commit.

</details>

<details>
<summary>File map</summary>

- `references/license_control.py` — adds the exact requested source substitution to the patch workflow.
- `API Document/chrono-graph-nexus/js/getting-started.html` — embeds the completed timeline example beside its source example.
- `API Document/chrono-graph-nexus/assets/getting-started/timeline-example.png` — stores the locally rendered example.
- `API Document/tools/make_chrono_example_image.mjs` — reproduces the image from the local timeline implementation.

Full diff: `git show ae3559338374849fd265abb72a40707ba465a713`

</details>
