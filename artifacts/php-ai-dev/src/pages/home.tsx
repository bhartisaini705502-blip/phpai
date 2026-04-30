import { Link } from "wouter";
import { Plus, Code, FolderGit2, CheckCircle2, Clock, AlertCircle, Loader2 } from "lucide-react";
import { 
  useListProjects, 
  useGetProjectStats,
} from "@workspace/api-client-react";
import { formatDistanceToNow } from "date-fns";

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case 'idle':
      return <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"><Clock size={12} /> Idle</span>;
    case 'generating':
      return <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/20 text-primary px-2 py-0.5 text-xs font-medium"><Loader2 size={12} className="animate-spin" /> Generating</span>;
    case 'completed':
      return <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 text-emerald-500 px-2 py-0.5 text-xs font-medium"><CheckCircle2 size={12} /> Completed</span>;
    case 'error':
      return <span className="inline-flex items-center gap-1.5 rounded-full bg-destructive/20 text-destructive px-2 py-0.5 text-xs font-medium"><AlertCircle size={12} /> Error</span>;
    default:
      return <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">{status}</span>;
  }
}

export default function Home() {
  const { data: stats, isLoading: statsLoading } = useGetProjectStats();
  const { data: projects, isLoading: projectsLoading } = useListProjects();

  return (
    <div className="flex-1 overflow-y-auto bg-background">
      <div className="mx-auto max-w-6xl p-8">
        <header className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">PHP AI Developer</h1>
            <p className="text-muted-foreground mt-1">Your personal senior PHP developer.</p>
          </div>
          <Link href="/projects/new" className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow transition-colors hover:bg-primary/90">
            <Plus size={16} />
            New Project
          </Link>
        </header>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-8">
          <div className="rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-primary/20 p-3 text-primary">
                <FolderGit2 size={24} />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">Total Projects</p>
                <h3 className="text-2xl font-bold">{statsLoading ? "-" : stats?.totalProjects || 0}</h3>
              </div>
            </div>
          </div>
          <div className="rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-blue-500/20 p-3 text-blue-500">
                <Code size={24} />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">Total Files</p>
                <h3 className="text-2xl font-bold">{statsLoading ? "-" : stats?.totalFiles || 0}</h3>
              </div>
            </div>
          </div>
          <div className="rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-amber-500/20 p-3 text-amber-500">
                <Loader2 size={24} />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">Generating</p>
                <h3 className="text-2xl font-bold">{statsLoading ? "-" : stats?.generatingCount || 0}</h3>
              </div>
            </div>
          </div>
          <div className="rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-emerald-500/20 p-3 text-emerald-500">
                <CheckCircle2 size={24} />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">Completed</p>
                <h3 className="text-2xl font-bold">{statsLoading ? "-" : stats?.completedCount || 0}</h3>
              </div>
            </div>
          </div>
        </div>

        <div>
          <h2 className="text-xl font-semibold mb-4">Recent Projects</h2>
          
          {projectsLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-24 w-full animate-pulse rounded-lg bg-muted/50 border border-border" />
              ))}
            </div>
          ) : projects?.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed p-12 text-center">
              <div className="rounded-full bg-primary/10 p-4 text-primary mb-4">
                <FolderGit2 size={32} />
              </div>
              <h3 className="text-lg font-semibold">No projects yet</h3>
              <p className="text-muted-foreground mt-1 mb-4 max-w-sm">Create your first PHP project and let the AI generate the boilerplate and architecture for you.</p>
              <Link href="/projects/new" className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow hover:bg-primary/90 transition-colors">
                <Plus size={16} />
                New Project
              </Link>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {projects?.map((project) => (
                <Link key={project.id} href={`/projects/${project.id}`} className="group flex flex-col rounded-xl border bg-card p-5 shadow-sm transition-all hover:shadow-md hover:border-primary/50 relative overflow-hidden">
                  <div className="mb-4 flex items-start justify-between">
                    <h3 className="font-semibold truncate pr-4 text-lg" title={project.name}>{project.name}</h3>
                    <StatusBadge status={project.status} />
                  </div>
                  <p className="text-sm text-muted-foreground line-clamp-2 mb-6 flex-1">
                    {project.description}
                  </p>
                  <div className="flex items-center justify-between text-xs text-muted-foreground mt-auto border-t border-border pt-4">
                    <span className="flex items-center gap-1.5"><Code size={14} /> {project.fileCount || 0} files</span>
                    <span>{formatDistanceToNow(new Date(project.updatedAt), { addSuffix: true })}</span>
                  </div>
                  {project.status === 'generating' && (
                    <div className="absolute bottom-0 left-0 h-1 bg-primary w-full animate-pulse" />
                  )}
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
