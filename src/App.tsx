import { ClockPanel } from './ui/ClockPanel';
import { HallView } from './ui/HallView';
import { Tablet } from './ui/Tablet';
import { Toast } from './ui/Toast';

function App() {
  return (
    <div className="app">
      <ClockPanel />
      <main className="app-main">
        <HallView />
      </main>
      <Tablet />
      <Toast />
    </div>
  );
}

export default App;
