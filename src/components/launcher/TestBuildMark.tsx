/**
 * The words "Test build" at the foot of every screen of a test build of the desktop app (src/lib/test-build.ts), menus
 * and driving alike, so it is never taken for the LibreCorsa installed beside it. In English only: test builds are
 * never published. It takes no clicks. launcher/build.mjs looks for `data-test-build` to pack the export with the right
 * launcher.
 */
export const TestBuildMark: React.FC = () => (
  <div aria-hidden data-test-build="" className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex justify-center">
    <span className="rounded-t-[3px] bg-lc-caution px-2 py-px text-[11px] leading-[14px] font-semibold text-lc-void">Test build</span>
  </div>
);
