import '@testing-library/jest-dom'
import { configure } from '@testing-library/dom'

// The coverage-instrumented CI runners are slow enough that the 1000 ms
// waitFor default intermittently misses state cycles triggered by a synthetic
// keydown (compare-pane swaps, editor opens, view flips). Five seconds keeps
// every bare wait comfortable without slowing the passing suite measurably;
// explicit per-call timeouts still override this.
configure({ asyncUtilTimeout: 5000 })