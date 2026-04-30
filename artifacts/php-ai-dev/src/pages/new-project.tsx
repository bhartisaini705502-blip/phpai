import { useState } from "react";
import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useCreateProject } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { getListProjectsQueryKey } from "@workspace/api-client-react";
import { ArrowLeft, Sparkles, Terminal } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const formSchema = z.object({
  name: z.string().min(1, "Project name is required").max(100),
  description: z.string().min(10, "Please provide a detailed description so the AI can generate a complete project").max(2000),
});

type FormValues = z.infer<typeof formSchema>;

export default function NewProject() {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const createProject = useCreateProject();
  
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: "",
      description: "",
    },
  });

  const onSubmit = async (values: FormValues) => {
    createProject.mutate(
      { data: values },
      {
        onSuccess: (project) => {
          queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
          setLocation(`/projects/${project.id}`);
        },
      }
    );
  };

  return (
    <div className="flex-1 overflow-y-auto bg-background p-6 lg:p-12">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-8 transition-colors">
          <ArrowLeft size={16} />
          Back to Dashboard
        </Link>
        
        <div className="mb-10">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-primary/20 text-primary mb-6">
            <Terminal size={24} />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">Create New PHP Project</h1>
          <p className="mt-4 text-lg text-muted-foreground">
            Describe your project idea in detail. Our AI will generate the entire PHP application architecture, routing, models, and boilerplate code.
          </p>
        </div>

        <div className="rounded-xl border bg-card p-6 sm:p-8 shadow-sm">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Project Name</FormLabel>
                    <FormControl>
                      <Input 
                        placeholder="e.g., laravel-crm-api, php-ecommerce-backend" 
                        {...field} 
                        className="h-12 bg-background font-mono text-sm"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-base">Project Description & Requirements</FormLabel>
                    <FormControl>
                      <Textarea 
                        placeholder="Build a modern CRM API using vanilla PHP 8.2 or a micro-framework. It needs endpoints for Users, Companies, and Deals. Include JWT authentication, a MySQL database schema, and proper error handling. Use PSR-4 autoloading..." 
                        {...field} 
                        className="min-h-[200px] resize-y bg-background font-mono text-sm p-4 leading-relaxed"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="pt-4 flex justify-end">
                <Button 
                  type="submit" 
                  size="lg"
                  className="gap-2 font-medium"
                  disabled={createProject.isPending}
                >
                  {createProject.isPending ? (
                    <>
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                      Initializing...
                    </>
                  ) : (
                    <>
                      <Sparkles size={18} />
                      Generate Project Code
                    </>
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </div>
      </div>
    </div>
  );
}
