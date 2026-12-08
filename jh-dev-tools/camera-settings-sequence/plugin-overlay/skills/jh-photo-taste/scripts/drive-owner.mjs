import {createHash} from 'node:crypto';

// Explicitly request the permission fields exposed by the authenticated Drive connector.
// owners / ownedByMe are not reliably retained in its normalized metadata response.
export const ownerMetadataFields='id,name,mimeType,parents,modifiedTime,size,trashed,shared,driveId,permissions(id,type,role,emailAddress,deleted)';
const ownerHash='82c48421386f2fcd59242e65d9c4f1fc5cca84623c8a086d48a81e3245599313';

export function driveMetadata(result) {
  if (!result || result.isError===true || result.error) return null;
  const value=result.structuredContent && (Array.isArray(result.content) || typeof result.isError==='boolean' ||
    Object.keys(result).length===1) ? result.structuredContent : result;
  return value && !value.error && value.isError!==true ? value : null;
}

export function hasPinnedPrivateOwner(result) {
  const m=driveMetadata(result);
  if (!m || m.shared!==false || m.trashed===true || m.ownedByMe===false || m.driveId || m.drive_id ||
      !Array.isArray(m.permissions)) return false;
  const owners=m.permissions.filter(p=>p?.role==='owner');
  if (owners.length!==1 || owners[0].type!=='user' || owners[0].deleted===true ||
      typeof owners[0].emailAddress!=='string') return false;
  return createHash('sha256').update(owners[0].emailAddress.trim().toLowerCase()).digest('hex')===ownerHash;
}
