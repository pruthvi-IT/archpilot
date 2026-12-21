export class WorkflowRequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
