-- Boards a team saved as templates, to start new designs from.
--
-- `data` holds the board as the workspace clipboard encodes it (transit
-- JSON, images inlined as data URIs), so a template pastes into any file of
-- the team. `thumbnail` is a small PNG/WebP data URI for the gallery.

CREATE TABLE team_template (
  id uuid PRIMARY KEY,

  team_id    uuid NOT NULL REFERENCES team(id) ON DELETE CASCADE DEFERRABLE,
  profile_id uuid NULL REFERENCES profile(id) ON DELETE SET NULL DEFERRABLE,

  created_at timestamptz NOT NULL DEFAULT now(),
  modified_at timestamptz NOT NULL DEFAULT now(),

  name text NOT NULL,
  category text NOT NULL,
  width double precision NOT NULL,
  height double precision NOT NULL,

  thumbnail text NULL,
  data bytea NOT NULL
);

CREATE INDEX team_template__team_id__idx
    ON team_template (team_id, created_at DESC);

CREATE INDEX team_template__profile_id__idx
    ON team_template (profile_id)
 WHERE profile_id IS NOT NULL;
