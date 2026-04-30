import { pgTable, text, serial, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { phpProjects } from "./projects";

export const phpFiles = pgTable("php_files", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id").notNull().references(() => phpProjects.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  content: text("content").notNull().default(""),
  language: text("language").notNull().default("php"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertPhpFileSchema = createInsertSchema(phpFiles).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPhpFile = z.infer<typeof insertPhpFileSchema>;
export type PhpFile = typeof phpFiles.$inferSelect;
