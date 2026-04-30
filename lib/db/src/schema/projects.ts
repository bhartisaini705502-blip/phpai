import { pgTable, text, serial, integer, timestamp, jsonb, varchar } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export type DatabaseConfig = {
  driver: "sqlite" | "mysql" | "pgsql";
  host?: string;
  port?: number;
  name?: string;
  user?: string;
  pass?: string;
};

export const phpProjects = pgTable("php_projects", {
  id: serial("id").primaryKey(),
  // Opaque shareable slug (D1). Decoupled from the auto-incrementing id so the
  // public URL can't leak total project count. Populated on insert by the API
  // server and backfilled for legacy rows.
  slug: varchar("slug", { length: 22 }).unique(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  status: text("status").notNull().default("idle"),
  fileCount: integer("file_count").notNull().default(0),
  databaseConfig: jsonb("database_config").$type<DatabaseConfig>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertPhpProjectSchema = createInsertSchema(phpProjects).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPhpProject = z.infer<typeof insertPhpProjectSchema>;
export type PhpProject = typeof phpProjects.$inferSelect;
