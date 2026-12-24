import { invoke } from '@tauri-apps/api/core';
import type { CommandArgs, CommandName, CommandResult } from './contracts/commands';
import { isAppErrorDto, type AppErrorDto } from './contracts/domain';

/** 统一的前端 IPC 错误（对应 Rust 侧 AppError { code, userMessage, retryable }） */
export class ApiError extends Error {
  code: string;
  retryable: boolean;
  userMessage: string;
  constructor(e: AppErrorDto) {
    super(e.userMessage);
    this.name = 'ApiError';
    this.code = e.code;
    this.retryable = e.retryable;
    this.userMessage = e.userMessage;
  }
}

/**
 * 调用 Rust command（唯一的前端访问后端入口，不接受任意 SQL 或任意文件路径）。
 */
export async function call<K extends CommandName>(name: K, args?: CommandArgs<K>): Promise<CommandResult<K>> {
  try {
    const payload = (args ?? {}) as Record<string, unknown>;
    return await invoke<CommandResult<K>>(name, payload);
  } catch (e) {
    if (isAppErrorDto(e)) throw new ApiError(e);
    if (e instanceof Error) {
      throw new ApiError({ code: 'unknown_error', userMessage: e.message || '操作失败', retryable: false });
    }
    throw new ApiError({ code: 'unknown_error', userMessage: typeof e === 'string' ? e : '操作失败', retryable: false });
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.userMessage;
  if (e instanceof Error) return e.message;
  return String(e);
}

export function errorCode(e: unknown): string | null {
  return e instanceof ApiError ? e.code : null;
}
