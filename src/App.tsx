import { ClockPanel } from './ui/ClockPanel';
import { HallView } from './ui/HallView';
import { LocationPanel } from './ui/LocationPanel';
import { Toast } from './ui/Toast';

function App() {
  return (
    <div className="app">
      <ClockPanel />
      <main className="app-main">
        <HallView />
        <LocationPanel />
      </main>
      <Toast />
    </div>
  );
}

export default App;
