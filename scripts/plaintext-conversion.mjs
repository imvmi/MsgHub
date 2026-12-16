import {createDecipheriv,createHmac} from 'node:crypto';

export function convertConfig(row, key) {
  if (!row.config_encrypted.startsWith('v1.')) return JSON.stringify(JSON.parse(row.config_encrypted));
  const [,iv,ciphertext] = row.config_encrypted.split('.');
  const bytes=Buffer.from(ciphertext,'base64');
  const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'base64'),Buffer.from(iv,'base64'));
  const context=row.owner_id==='owner'?row.name:JSON.stringify([row.owner_id,row.name]);
  decipher.setAAD(Buffer.from(context));decipher.setAuthTag(bytes.subarray(-16));
  return JSON.stringify(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(0,-16)),decipher.final()]).toString('utf8')));
}
export function convertPassword(hash, key) {
  if (!hash?.startsWith('pbkdf2-sha256-hmac-v1$') || hash.split('$').length===5) return hash;
  const verifier=createHmac('sha256',key).update('msgpusher/password-pepper/v1').digest('base64');
  return hash+'$'+verifier;
}
