import type {ComponentProps} from 'react'
import './multiline-field.css'

/**
 * DSH ui-primitives 0.2.3-alpha.4 exports Input (single line) and InlineEditor
 * (autofocus, Enter saves, Escape cancels), but no multiline form control.
 * Keep browser editing and composition intact, including uncontrolled secret fields.
 */
export function MultilineField({className,...props}:ComponentProps<'textarea'>){
 return <textarea {...props} className={className?'cluskit-multiline '+className:'cluskit-multiline'}/>
}
