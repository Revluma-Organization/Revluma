-- Drop waitlist_users columns left over from the original waitlist form.
-- The Founding Merchants application (20261127000000) never collects them:
-- every row had them empty (NULL, '' or false) when this was written.
-- lead_score was never calculated (always 0) and interested_in_beta only
-- mirrored founding_interest. Their indexes (idx_waitlist_country,
-- idx_waitlist_industry, idx_waitlist_lead_score) are dropped with them.

ALTER TABLE waitlist_users
    DROP COLUMN IF EXISTS twitter_handle,
    DROP COLUMN IF EXISTS tiktok_handle,
    DROP COLUMN IF EXISTS instagram_handle,
    DROP COLUMN IF EXISTS website_url,
    DROP COLUMN IF EXISTS industry,
    DROP COLUMN IF EXISTS country,
    DROP COLUMN IF EXISTS state_region,
    DROP COLUMN IF EXISTS team_size,
    DROP COLUMN IF EXISTS monthly_revenue_range,
    DROP COLUMN IF EXISTS ecommerce_platform,
    DROP COLUMN IF EXISTS email_platform,
    DROP COLUMN IF EXISTS analytics_platform,
    DROP COLUMN IF EXISTS support_platform,
    DROP COLUMN IF EXISTS ad_platform,
    DROP COLUMN IF EXISTS primary_goal,
    DROP COLUMN IF EXISTS biggest_challenge,
    DROP COLUMN IF EXISTS current_churn_problem,
    DROP COLUMN IF EXISTS abandoned_cart_problem,
    DROP COLUMN IF EXISTS retention_problem,
    DROP COLUMN IF EXISTS revenue_visibility_problem,
    DROP COLUMN IF EXISTS why_join_waitlist,
    DROP COLUMN IF EXISTS lead_score,
    DROP COLUMN IF EXISTS interested_in_beta;
