import { useState } from "react";

function App() {
  const [batch_id, setBatchId] = useState("");
  const [Vi, setVi] = useState("");
  const [Vn, setVn] = useState("");
  const [Vk, setVk] = useState("");
  const [loss, setLoss] = useState("");

  const handleSubmit = async () => {
    try {
      const res = await fetch("http://localhost:3000/production", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          batch_id: batch_id,
          Vi: Number(Vi),
          Vn: Number(Vn),
          Vk: Number(Vk),
          loss_percent: Number(loss)
        })
      });

      const data = await res.json();
      console.log(data);
      alert("SUCCESS ✅");
    } catch (err) {
      console.error(err);
      alert("ERROR ❌");
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <h2>SAF Production</h2>

      <input placeholder="Batch ID" onChange={e => setBatchId(e.target.value)} /><br /><br />
      <input placeholder="Vi" onChange={e => setVi(e.target.value)} /><br /><br />
      <input placeholder="Vn" onChange={e => setVn(e.target.value)} /><br /><br />
      <input placeholder="Vk" onChange={e => setVk(e.target.value)} /><br /><br />
      <input placeholder="Loss %" onChange={e => setLoss(e.target.value)} /><br /><br />

      <button onClick={handleSubmit}>Submit</button>
    </div>
  );
}

export default App;