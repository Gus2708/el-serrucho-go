/** Turns a failed "materializar-compra-factura" call into text that says what to do. */

interface FunctionErrorLike {
  readonly name?: string;
  readonly message?: string;
  readonly context?: { readonly json?: () => Promise<unknown> };
}

const SERVER_WITHOUT_DETAIL = 'El servidor no pudo crear la compra y no explicó por qué. Tu revisión sigue guardada: inténtalo otra vez.';
const NO_CONNECTION = 'No hubo conexión con el servidor. Tu revisión sigue guardada: revisa el internet e inténtalo otra vez.';

async function serverMessage(error: FunctionErrorLike): Promise<string | null> {
  try {
    const body = (await error.context?.json?.()) as { error?: { message?: unknown } } | null | undefined;
    const message = body?.error?.message;
    return typeof message === 'string' && message ? message : null;
  } catch {
    return null;
  }
}

export async function mensajeErrorMaterializacion(error: unknown): Promise<string> {
  const failure = (error ?? {}) as FunctionErrorLike;
  if (failure.name === 'FunctionsHttpError') return (await serverMessage(failure)) ?? SERVER_WITHOUT_DETAIL;
  if (failure.name === 'FunctionsFetchError' || failure.name === 'FunctionsRelayError') return NO_CONNECTION;
  return failure.message || SERVER_WITHOUT_DETAIL;
}
