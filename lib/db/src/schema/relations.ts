import { relations } from "drizzle-orm";
import { conversations } from "./conversations";
import { messages } from "./messages";
import { phpProjects } from "./projects";
import { phpFiles } from "./php-files";
import { phpCheckpoints } from "./php-checkpoints";

export const conversationsRelations = relations(conversations, ({ many }) => ({
  messages: many(messages),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
}));

export const phpProjectsRelations = relations(phpProjects, ({ many }) => ({
  files: many(phpFiles),
  checkpoints: many(phpCheckpoints),
}));

export const phpFilesRelations = relations(phpFiles, ({ one }) => ({
  project: one(phpProjects, {
    fields: [phpFiles.projectId],
    references: [phpProjects.id],
  }),
}));

export const phpCheckpointsRelations = relations(phpCheckpoints, ({ one }) => ({
  project: one(phpProjects, {
    fields: [phpCheckpoints.projectId],
    references: [phpProjects.id],
  }),
}));
