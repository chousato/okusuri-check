// 圧縮された画像の寸法をブラウザで展開する前に確認する。
export async function checkImage(file) {
  if (!file?.size || file.size>16*1024*1024) throw Error('16MB以下の写真を選んでください。');
  const b=new Uint8Array(await file.slice(0,512*1024).arrayBuffer());
  const v=new DataView(b.buffer);
  let width=0,height=0;
  if (b.length>=24 && v.getUint32(0)===0x89504e47 && v.getUint32(4)===0x0d0a1a0a) {
    width=v.getUint32(16); height=v.getUint32(20);
  } else if(b[0]===255 && b[1]===216) {
    let i=2;
    while (i+9<b.length && b[i]===255) {
      while(b[i]===255) i++;
      const tag=b[i++];
      if([192,193,194].includes(tag)) {height=v.getUint16(i+3);width=v.getUint16(i+5);break;}
      const n=v.getUint16(i);
      if(n<2) break;
      i+=n;
    }
  }
  if(!width || !height || width*height>24000000 || Math.max(width,height)>10000)
    throw Error('2400万画素以下のJPEGまたはPNGを選んでください。');
}
// 薬の写真を縮小して保存用の文字（data URL）にする（設計書 D-04：長い辺 800 ピクセル程度）

export async function resizePhoto(file, maxSide = 800, quality = 0.8) {
  await checkImage(file);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}
