import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WorkflowError, type WorkflowCheckpoint, type WorkflowStatus } from './types.js';

const WORKFLOW_STATUSES: readonly WorkflowStatus[] = [
  'draft',
  'awaiting_approval',
  'running',
  'completed',
  'failed',
];

function assertCheckpointShape(value: unknown, expectedWorkflowId: string): WorkflowCheckpoint {
  if (!value || typeof value !== 'object') {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint file is not a JSON object');
  }
  const checkpoint = value as Partial<WorkflowCheckpoint>;
  if (checkpoint.version !== 1) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Unsupported checkpoint version');
  }
  if (checkpoint.workflowId !== expectedWorkflowId) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint workflowId does not match the requested workflow');
  }
  if (typeof checkpoint.tenantId !== 'string' || checkpoint.tenantId.length === 0) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint tenantId is missing');
  }
  if (typeof checkpoint.status !== 'string' || !WORKFLOW_STATUSES.includes(checkpoint.status)) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint status is invalid');
  }
  if (!checkpoint.definition || typeof checkpoint.definition !== 'object') {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint definition is missing');
  }
  if (
    !Array.isArray(checkpoint.steps) ||
    !Array.isArray(checkpoint.audit) ||
    !Array.isArray(checkpoint.usedApprovalJtis)
  ) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint steps/audit/usedApprovalJtis are malformed');
  }
  if (typeof checkpoint.currentStepIndex !== 'number' || checkpoint.currentStepIndex < 0) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint currentStepIndex is invalid');
  }
  if (typeof checkpoint.createdAt !== 'string' || typeof checkpoint.updatedAt !== 'string') {
    throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint timestamps are invalid');
  }
  return checkpoint as WorkflowCheckpoint;
}

function parseCheckpoint(filePath: string, expectedWorkflowId: string): WorkflowCheckpoint {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new WorkflowError('CHECKPOINT_CORRUPT', `Unable to read checkpoint file: ${String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WorkflowError('CHECKPOINT_CORRUPT', `Checkpoint file is not valid JSON: ${filePath}`);
  }
  return assertCheckpointShape(parsed, expectedWorkflowId);
}

export class CheckpointStore {
  private readonly directory: string;

  public constructor(directory: string) {
    if (typeof directory !== 'string' || directory.trim().length === 0) {
      throw new WorkflowError('INVALID_CONFIGURATION', 'checkpointDir must be a non-empty path');
    }
    this.directory = path.resolve(directory);
    try {
      fs.mkdirSync(this.directory, { recursive: true });
    } catch (error) {
      throw new WorkflowError(
        'INVALID_CONFIGURATION',
        `Unable to create checkpoint directory "${this.directory}": ${String(error)}`,
      );
    }
  }

  public getDirectory(): string {
    return this.directory;
  }

  public filePathFor(workflowId: string): string {
    const digest = createHash('sha256').update(workflowId, 'utf8').digest('hex').slice(0, 40);
    return path.join(this.directory, `workflow-${digest}.json`);
  }

  public has(workflowId: string): boolean {
    return fs.existsSync(this.filePathFor(workflowId));
  }

  public load(workflowId: string): WorkflowCheckpoint | null {
    const filePath = this.filePathFor(workflowId);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return parseCheckpoint(filePath, workflowId);
  }

  public save(checkpoint: WorkflowCheckpoint): void {
    const filePath = this.filePathFor(checkpoint.workflowId);
    const tempPath = path.join(
      this.directory,
      `${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
    );
    const serialized = `${JSON.stringify(checkpoint)}\n`;

    let fd: number | undefined;
    try {
      fd = fs.openSync(tempPath, 'w');
      fs.writeFileSync(fd, serialized, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          fd = undefined;
        }
      }
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        void 0;
      }
      throw new WorkflowError(
        'CHECKPOINT_WRITE_FAILED',
        `Failed to persist checkpoint atomically: ${String(error)}`,
      );
    }
  }

  public list(): WorkflowCheckpoint[] {
    const entries = fs
      .readdirSync(this.directory)
      .filter((name) => name.startsWith('workflow-') && name.endsWith('.json'));
    const checkpoints: WorkflowCheckpoint[] = [];
    for (const name of entries) {
      const filePath = path.join(this.directory, name);
      let raw: string;
      try {
        raw = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as { workflowId?: unknown }).workflowId === 'string'
      ) {
        const workflowId = (parsed as { workflowId: string }).workflowId;
        checkpoints.push(assertCheckpointShape(parsed, workflowId));
      }
    }
    return checkpoints;
  }
}
