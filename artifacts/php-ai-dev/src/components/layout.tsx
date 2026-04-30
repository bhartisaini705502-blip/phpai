import { Link, useLocation } from "wouter";
import { Code2, Folder, LayoutDashboard, Plus, Settings } from "lucide-react";
import { cn } from "@/lib/utils";

export function Layout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();

  return (
    <div className="flex h-screen w-full bg-background overflow-hidden">
      <div className="w-16 flex-none border-r bg-card flex flex-col items-center py-4 justify-between z-20">
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 rounded-lg bg-primary/20 flex items-center justify-center text-primary mb-2">
            <Code2 size={24} />
          </div>
          
          <Link href="/" className={cn("p-3 rounded-xl hover:bg-accent hover:text-accent-foreground transition-colors group relative", location === "/" ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
            <LayoutDashboard size={20} />
            <div className="absolute left-full ml-2 px-2 py-1 bg-popover text-popover-foreground text-xs rounded opacity-0 group-hover:opacity-100 pointer-events-none z-50 whitespace-nowrap font-medium border border-border">
              Dashboard
            </div>
          </Link>
          
          <Link href="/projects/new" className={cn("p-3 rounded-xl hover:bg-accent hover:text-accent-foreground transition-colors group relative", location === "/projects/new" ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
            <Plus size={20} />
            <div className="absolute left-full ml-2 px-2 py-1 bg-popover text-popover-foreground text-xs rounded opacity-0 group-hover:opacity-100 pointer-events-none z-50 whitespace-nowrap font-medium border border-border">
              New Project
            </div>
          </Link>
        </div>
        
        <div className="flex flex-col items-center gap-4">
          <button className="p-3 rounded-xl text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors group relative">
            <Settings size={20} />
            <div className="absolute left-full ml-2 px-2 py-1 bg-popover text-popover-foreground text-xs rounded opacity-0 group-hover:opacity-100 pointer-events-none z-50 whitespace-nowrap font-medium border border-border">
              Settings
            </div>
          </button>
        </div>
      </div>
      <div className="flex-1 flex flex-col overflow-hidden relative z-10">
        {children}
      </div>
    </div>
  );
}
