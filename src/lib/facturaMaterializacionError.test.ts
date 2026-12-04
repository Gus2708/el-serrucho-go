import { mensajeErrorMaterializacion } from './facturaMaterializacionError';

const http = (status: number, body: unknown) => ({
  name: 'FunctionsHttpError',
  message: 'Edge Function returned a non-2xx status code',
  context: { status, json: async () => body },
});

describe('mensajeErrorMaterializacion', () => {
  it('shows the message the server wrote', async () => {
    await expect(mensajeErrorMaterializacion(http(409, { error: { code: 'revision_bloqueada', message: 'Cambia el producto de la hoja 2' } })))
      .resolves.toBe('Cambia el producto de la hoja 2');
  });

  it('never shows the raw function error when the body cannot be read', async () => {
    const mensaje = await mensajeErrorMaterializacion(http(500, null));

    expect(mensaje).not.toMatch(/non-2xx/);
    expect(mensaje).toMatch(/Tu revisión sigue guardada/);
  });

  it('explains a lost connection', async () => {
    await expect(mensajeErrorMaterializacion({ name: 'FunctionsFetchError', message: 'Failed to send a request' }))
      .resolves.toMatch(/conexión/);
  });

  it('keeps messages the app raised itself', async () => {
    await expect(mensajeErrorMaterializacion(new Error('Guarda la revisión primero.'))).resolves.toBe('Guarda la revisión primero.');
  });
});
