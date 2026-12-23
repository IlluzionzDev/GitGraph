import { useState } from 'react'
import type { DiffPayload } from '../../../../shared/types'

export function ImageDiff({ image }: { image: NonNullable<DiffPayload['image']> }) {
  const [sizes, setSizes] = useState<Record<string, string>>({})
  const side = (title: string, url: string | null) => (
    <figure>
      <figcaption>{title} {url && sizes[title] && <span className="muted">{sizes[title]}</span>}</figcaption>
      {url ? (
        <img src={url} alt={title} onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setSizes((s) => ({ ...s, [title]: `${w} × ${h}` })) }} />
      ) : (
        <p className="muted">{title === 'Before' ? 'Did not exist' : 'Deleted'}</p>
      )}
    </figure>
  )
  return <div className="image-diff">{side('Before', image.before)}{side('After', image.after)}</div>
}
