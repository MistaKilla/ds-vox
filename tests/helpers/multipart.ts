/** Parse the multipart/form-data body a provider sent to a mock server. */

export async function parseMultipart(
  body: Buffer,
  contentType: string | string[] | undefined,
): Promise<FormData> {
  if (typeof contentType !== 'string') throw new Error('Mock request carries no multipart Content-Type')
  return await new Response(new Uint8Array(body), {
    headers: { 'content-type': contentType },
  }).formData()
}

export async function filePartBytes(form: FormData, field: string): Promise<Buffer> {
  const value = form.get(field)
  if (!(value instanceof Blob)) throw new Error(`Multipart field "${field}" is not a file/blob`)
  return Buffer.from(await value.arrayBuffer())
}
