CREATE INDEX `enrollments_course_user_idx` ON `enrollments` (`course_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `enrollments_user_idx` ON `enrollments` (`user_id`);--> statement-breakpoint
CREATE INDEX `lesson_progress_lesson_user_idx` ON `lesson_progress` (`lesson_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `lesson_progress_user_idx` ON `lesson_progress` (`user_id`);--> statement-breakpoint
CREATE INDEX `quiz_attempts_quiz_user_idx` ON `quiz_attempts` (`quiz_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `quiz_attempts_user_idx` ON `quiz_attempts` (`user_id`);--> statement-breakpoint
CREATE INDEX `video_watch_events_lesson_user_idx` ON `video_watch_events` (`lesson_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `video_watch_events_user_idx` ON `video_watch_events` (`user_id`);