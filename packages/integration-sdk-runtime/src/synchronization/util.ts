import { promisify } from 'util';
import { gzip } from 'zlib';

const gz = promisify(gzip);
export async function gzipData(data: object | string) {
  return await gz(typeof data === 'string' ? data : JSON.stringify(data));
}
