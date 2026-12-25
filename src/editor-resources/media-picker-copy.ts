export const MEDIA_PICKER_COPY = {
  previous: '上一页',
  next: '下一页',
  page: (page: number, pages: number, total: number) => `第 ${page} / ${pages} 页 · ${total} 张`,
  selected: '待使用的图片',
  current: '当前已使用',
  used: '已使用',
  unavailable: '暂无预览',
} as const
