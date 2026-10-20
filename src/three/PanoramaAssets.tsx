import { Component, type ReactNode } from 'react'
import { usePanoramaCapture } from './panoramaState'

/** A failed model on another floor must fail capture without unmounting the editor canvas. */
export default class PanoramaAssets extends Component<{ active: boolean; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error) { if (this.props.active) usePanoramaCapture.setState({ error: error.message }) }
  render() {
    if (this.state.error) {
      if (!this.props.active) throw this.state.error
      return null
    }
    return this.props.children
  }
}
