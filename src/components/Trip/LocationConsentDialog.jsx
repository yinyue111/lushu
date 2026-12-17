import { Dialog, DialogContent } from '../ui/dialog';
import { Button } from '../ui/button';

// 单独征得定位同意：在浏览器权限弹窗之前说明用途、保存方式与撤回方式。
/** @param {{ open: boolean, onAgree: () => void, onDecline: () => void }} props */
export default function LocationConsentDialog({ open, onAgree, onDecline }) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onDecline();
      }}
    >
      <DialogContent title="用你的位置核对是否到达？" description="只有点「同意并定位」后才会请求浏览器定位。">
        <div className="space-y-3 text-copy">
          <p>只有在你打卡时主动选择定位，我们才会读取一次当前位置，和这站的位置对照，核对你是否到达。</p>
          <p>开启云端同步后，经纬度、定位精度、坐标系标注和浏览器标识会随这条打卡一起上传，保存在云端。</p>
          <p>我们不会在后台追踪你，不会连续定位，也不会把位置用于广告。不同意定位也能打卡，记录会作为普通反馈保留。</p>
          <p>你可以在「我的」导出这些记录，注销账号时会一并删除。也可以随时在隐私说明页撤回这台设备上的定位同意。</p>
          <p className="text-meta text-muted">
            详见{' '}
            <a className="underline" href="/privacy" target="_blank" rel="noreferrer">
              隐私说明（草案）
            </a>
            。
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="soft" onClick={onDecline}>
              暂不同意
            </Button>
            <Button variant="dark" onClick={onAgree}>
              同意并定位
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
