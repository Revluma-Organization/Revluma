-- Thumbs-down follow-up reasons on Rev answers (ChatGPT "Tell us more":
-- reason chips plus an optional comment).
-- Additive-only: two nullable columns on the backend-only feedback table.
-- RLS, grants and policies are unchanged (service role only). Existing rows
-- keep NULL, which means "no reason given".

ALTER TABLE conversation_message_feedback
    ADD COLUMN IF NOT EXISTS reason text,
    ADD COLUMN IF NOT EXISTS comment text;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'conversation_message_feedback_reason_check'
    ) THEN
        ALTER TABLE conversation_message_feedback
            ADD CONSTRAINT conversation_message_feedback_reason_check
            CHECK (reason IS NULL OR reason IN ('incorrect', 'instructions', 'not_helpful', 'too_long', 'too_short', 'other'));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'conversation_message_feedback_comment_check'
    ) THEN
        ALTER TABLE conversation_message_feedback
            ADD CONSTRAINT conversation_message_feedback_comment_check
            CHECK (comment IS NULL OR char_length(comment) <= 1000);
    END IF;
    -- A reason or comment only ever explains a thumbs down.
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'conversation_message_feedback_details_down_check'
    ) THEN
        ALTER TABLE conversation_message_feedback
            ADD CONSTRAINT conversation_message_feedback_details_down_check
            CHECK (rating = 'down' OR (reason IS NULL AND comment IS NULL));
    END IF;
END $$;
