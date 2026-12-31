import { useEffect } from "react";
import { askAgain, useConsent } from "../analytics";

export function Privacy() {
  const { choice } = useConsent();
  useEffect(() => {
    document.title = "Privacy | Buy me a beer";
  }, []);
  return (
    <div className="card narrow privacy">
      <h1>Privacy</h1>
      <p>This site counts its own visits, to see which pages are used. The counting runs on our own server. There are no ads, and nothing is sent to an analytics company.</p>

      <h2>What is counted</h2>
      <ul>
        <li>Which page was opened, and when. Transaction ids are removed from the address.</li>
        <li>The website you came from (only its domain name), and campaign tags in the link.</li>
        <li>How many seconds the page was on screen.</li>
        <li>Phone, tablet or computer, and the name of the browser.</li>
        <li>The country, only if the network in front of our server tells us.</li>
        <li>Steps on the page: a wallet connected (EVM or Solana, not the address), the pay button pressed, a beer sent (network, coin, dollar amount and jar), a jar made, a share button pressed, and your answer to the question below.</li>
      </ul>
      <p>We do not store your IP address or your browser's full description. Analytics does not store wallet addresses.</p>

      <h2>If you press Yes</h2>
      <p>Your browser keeps a random id, and each count carries it. This shows us when the same browser comes back on another day. It holds no name and nothing about you. The pages you opened just before pressing Yes are counted under the id too.</p>

      <h2>If you press No, or do not answer</h2>
      <p>Nothing is kept in your browser for counting. Our server makes a code from your IP address, your browser's description and a random value that changes every day. The old random value is deleted, so the code of one day cannot be connected to another day.</p>
      <p>Your answer itself is kept in your browser, so we do not ask again.</p>

      <h2>How long it is kept</h2>
      <p>The single counts are deleted after 13 months. Totals per day (such as visitors, visits, page views and share presses) are kept.</p>

      <h2>Change your choice</h2>
      <p>
        Your choice now: <strong>{choice === "yes" ? "Yes" : choice === "no" ? "No" : "not answered"}</strong>. You can change it here or with "Analytics choice" at the bottom of any page. It takes effect at once, and No removes the id from your browser.
      </p>
      <button type="button" className="button" onClick={askAgain}>
        Change my choice
      </button>
    </div>
  );
}
