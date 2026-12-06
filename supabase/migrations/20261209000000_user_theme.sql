-- Light or dark is each person's own choice on a canvas, saved with their prefs like
-- their camera (projects.state->project->theme used to set it for everyone).
alter table public.user_project_prefs
  add column theme text check (theme in ('light', 'dark'));
