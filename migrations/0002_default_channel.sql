-- Per-user default channel for pushes that omit "channel"; configured on the settings page.
ALTER TABLE user_settings ADD COLUMN default_channel TEXT NOT NULL DEFAULT 'none';
