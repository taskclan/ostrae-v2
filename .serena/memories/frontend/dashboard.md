# Frontend dashboard

- Start at `app.main.data.dashboard`, `app.main.data.team` and `app.main.ui.dashboard.team`. Dashboard initialization fetches projects and fonts, subscribes to the team and processes WebSocket messages for the global, profile, team and present organization topics.
- Project fetch replaces each project map rather than merging, so a removed `deleted-at` does not linger. File summaries from creation or duplication omit `:data`. Mutations can be optimistic; bulk permanent deletion and restoration use SSE progress.
- Pending invitations are visible only to team admins, including owners. On `insufficient-permissions`, `fetch-invitations` clears the cached list so a demoted admin cannot keep seeing email addresses or invitation controls.
- The organization send-invitations policy does not gate listing, but gates inviting, role changes, selection, resend, deletion and link copying. Owner invitation links additionally require the team owner. Backend permission boundaries are in `mem:backend/permissions`.
- Import analysis and uploads are `mem:frontend/imports`; the separate viewer is `mem:frontend/viewer`.
- The Libraries page lists the files the team shares. Below them, `library-catalog*` offers every built-in template from `backend/resources/app/onboarding.edn`, with the same flag and edit permission as the templates strip on Projects and Drafts. A built-in template arrives in Drafts as a shared file, so it shows up among the team's libraries.
