PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_giveaway_participants` (
	`giveaway_id` text NOT NULL,
	`user_id` text NOT NULL,
	`won` integer DEFAULT false NOT NULL,
	`wonPreviously` integer DEFAULT false NOT NULL,
	`claimed` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`giveaway_id`) REFERENCES `giveaways`(`uuid`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "cannot_claim_without_win" CHECK("__new_giveaway_participants"."claimed" = false OR "__new_giveaway_participants"."won" = true),
	CONSTRAINT "won_previously_must_be_true_if_won_is" CHECK("__new_giveaway_participants"."won" = false OR "__new_giveaway_participants"."wonPreviously" = true)
);
--> statement-breakpoint
INSERT INTO `__new_giveaway_participants`("giveaway_id", "user_id", "won", "wonPreviously", "claimed") SELECT "giveaway_id", "user_id", "won", "won", "claimed" FROM `giveaway_participants`;--> statement-breakpoint
DROP TABLE `giveaway_participants`;--> statement-breakpoint
ALTER TABLE `__new_giveaway_participants` RENAME TO `giveaway_participants`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
