import * as React from "react";
import { cn } from "../../lib/utils";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]",
        className
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col space-y-1 border-b border-[var(--border-subtle)] px-5 py-4", className)} {...props} />;
}

type CardTitleProps = Omit<React.HTMLAttributes<HTMLHeadingElement>, "children" | "dangerouslySetInnerHTML" | "aria-hidden"> & {
  children: Exclude<React.ReactNode, null | undefined | boolean>;
};

export function CardTitle({ children, className, ...props }: CardTitleProps) {
  return <h2 className={cn("text-sm font-semibold tracking-tight text-[var(--text-primary)]", className)} {...props}>{children}</h2>;
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs text-[var(--text-secondary)]", className)} {...props} />;
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-5", className)} {...props} />;
}
