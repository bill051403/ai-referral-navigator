import Link from "next/link";

export default function LandingPage() {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-8">
      <h1 className="text-4xl font-bold mb-4">AI Referral Navigator</h1>
      <p className="text-lg text-gray-600 mb-8 text-center max-w-lg">
        Find the best referral targets on LinkedIn, generate personalized
        outreach, and manage your networking pipeline.
      </p>
      <div className="flex gap-4">
        <Link
          href="/auth/login"
          className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          Log In
        </Link>
        <Link
          href="/auth/signup"
          className="px-6 py-3 border border-blue-600 text-blue-600 rounded-lg hover:bg-blue-50"
        >
          Sign Up
        </Link>
      </div>
    </div>
  );
}
