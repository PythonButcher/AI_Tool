# Datastream Hub launcher layout for Gemini

Goal: Refine the signed-in Datastream Hub so the introduction and applications feel like one compact, aligned workspace and the layout can grow as more apps are added.

## Layout to implement

- Keep the condensed feel. Top-align the introduction and launcher in a single flow with shared left and right edges. Use about 16–24 px between the intro and Devstream and about 12 px between cards as starting points. Check the stage's vertical distribution and remove the viewport-driven gap that makes the launcher float halfway down the page.
- Put Devstream first in a shallow, full-width featured row. Align its icon, title, description, and launch button on a clear baseline, with the button at the right edge on desktop. Keep the capability list compact and let it wrap at narrow widths.
- Put Slipstream, Context Ledger, and Publishing Portal directly below in three equal-width columns at the screenshot width. Use the same internal padding and icon placement for every companion. Align names and status indicators across the row. Let descriptions wrap, and anchor Startup note and Open to a shared footer baseline. Use readable text, subtle borders, and a single strong primary action.
- Use a responsive grid driven by available launcher width. Three companion columns should fit at the screenshot width, with two on smaller layouts and one on phones. As apps are added, fill the grid left to right and continue on new rows. Keep partial rows aligned to the same column tracks after filtering.
- Fit the intro and all four current applications, including their actions, in the initial desktop view at approximately 994 × 802 CSS pixels. Keep the entire page within the viewport width. On phones, shorter windows, or with a larger catalog, let the page scroll vertically as needed. Keep the primary launch action easy to find. Avoid horizontal overflow, clipped text, tiny controls, and a nested scrolling panel for the app grid.

## Scope and existing behavior

This is a frontend layout repair. Start with `frontend/frontend/src/components/layout/PlatformHub.jsx` and `PlatformHub.css` in the same directory. Inspect `PlatformApplicationsSection`, the parent stage and canvas sizing, and the companion grid rules. The current working tree has Hub edits. Build on them.

The existing component receives featured and companion records and launch links. Retain those inputs, app order, destinations, access behavior, status meanings, Startup note interactions, the catalog filter, and keyboard navigation. Keep the sign-in landing, reader workspace, and the Hub's surrounding controls and content intact. Use existing light and dark theme tokens. Keep changes scoped to launcher markup and CSS, plus `PlatformHub.test.jsx` if an assertion needs to change. Leave backend, contracts, phase records, and `GEMINI.md` files untouched.

## Evidence to return

- Show the resulting page at approximately 994 × 802, at a wider desktop size, and at 390 px wide. Cover light and dark themes. The screenshot-width view should show the four launchers and their actions together, with no large gap between the intro and Devstream.
- Demonstrate the same desktop grid with 8–12 temporary fixture apps, including a partial last row and a longer title or description. Remove the temporary data from the deliverable. Confirm app filtering, launch links, Startup note, and keyboard focus.
- Run `npm --prefix frontend/frontend test -- --watchAll=false --runInBand PlatformHub.test.jsx`, `npm --prefix frontend/frontend run build`, and `git diff --check`. Return the screenshots, changed files, and check results in the designated Gemini conversation for review.
