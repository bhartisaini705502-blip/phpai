import { pgTable, text, serial, integer, timestamp, jsonb } from "drizzle-orm/pg-core";
import { phpProjects } from "./projects";

export type CheckpointFileSnapshot = {
  path: string;
  content: string;
  language: string;
};

export const phpCheckpoints = pgTable("php_checkpoints", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id").notNull().references(() => phpProjects.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  trigger: text("trigger").notNull().default("manual"),
  fileCount: integer("file_count").notNull().default(0),
  files: jsonb("files").notNull().$type<CheckpointFileSnapshot[]>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type PhpCheckpoint = typeof phpCheckpoints.$inferSelect;
