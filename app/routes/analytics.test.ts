import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import { loader } from "./analytics";

const URL = "http://localhost/analytics";

/** Calls the loader with a real signed session cookie, or none. */
async function load(userId: number | null, url = URL) {
  const headers = new Headers();
  if (userId !== null) {
    headers.set("Cookie", await setCurrentUserId(new Request(URL), userId));
  }
  const request = new Request(url, { headers });
  return loader({ request, params: {} } as Parameters<typeof loader>[0]);
}

function createUser(name: string, role: schema.UserRole) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name}@example.com`, role })
    .returning()
    .get();
}

describe("analytics overview loader", () => {
  let otherInstructor: ReturnType<typeof createUser>;
  let otherCourse: { id: number };

  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);

    otherInstructor = createUser("other", schema.UserRole.Instructor);
    otherCourse = testDb
      .insert(schema.courses)
      .values({
        title: "Other Course",
        slug: "other-course",
        description: "Other",
        salesCopy: "Other",
        instructorId: otherInstructor.id,
        categoryId: base.category.id,
        status: schema.CourseStatus.Published,
      })
      .returning()
      .get();

    const secondStudent = createUser("second", schema.UserRole.Student);
    testDb
      .insert(schema.enrollments)
      .values([
        { userId: base.user.id, courseId: base.course.id },
        { userId: base.user.id, courseId: otherCourse.id },
        { userId: secondStudent.id, courseId: otherCourse.id },
      ])
      .run();
  });

  it("rejects a signed-out visitor with 401", async () => {
    await expect(load(null)).rejects.toMatchObject({ init: { status: 401 } });
  });

  it("rejects a student with 403, even one who is enrolled", async () => {
    await expect(load(base.user.id)).rejects.toMatchObject({
      init: { status: 403 },
    });
  });

  it("rejects a former instructor whose course still names them", async () => {
    testDb
      .update(schema.users)
      .set({ role: schema.UserRole.Student })
      .where(eq(schema.users.id, base.instructor.id))
      .run();

    await expect(load(base.instructor.id)).rejects.toMatchObject({
      init: { status: 403 },
    });
  });

  it("shows an administrator every course", async () => {
    const admin = createUser("admin", schema.UserRole.Admin);

    const { courses, totals } = await load(admin.id);

    expect(courses.map((course) => course.id)).toEqual([
      otherCourse.id,
      base.course.id,
    ]);
    expect(totals).toMatchObject({ uniqueStudents: 2, enrollments: 3 });
  });

  it("shows an instructor only their courses and those courses' totals", async () => {
    const { courses, totals } = await load(base.instructor.id);

    expect(courses.map((course) => course.id)).toEqual([base.course.id]);
    expect(totals).toMatchObject({ uniqueStudents: 1, enrollments: 1 });
  });

  it("does not let the URL widen an instructor's courses", async () => {
    const { courses } = await load(
      base.instructor.id,
      `${URL}?courseId=${otherCourse.id}&instructorId=${otherInstructor.id}`
    );

    expect(courses.map((course) => course.id)).toEqual([base.course.id]);
  });

  it("shows an instructor with no courses nothing", async () => {
    const newcomer = createUser("newcomer", schema.UserRole.Instructor);

    const { courses, totals } = await load(newcomer.id);

    expect(courses).toEqual([]);
    expect(totals).toMatchObject({ uniqueStudents: 0, enrollments: 0 });
  });
});
